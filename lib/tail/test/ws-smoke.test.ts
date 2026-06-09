/**
 * Sub-app auth wiring regression (bug fixed in commit fb5747e).
 *
 * The bug: createTailAuthMiddleware was mounted on the PARENT Hono app
 * (`app.use("/api/*", tailAuth)`), but @hono/node-ws dispatches WebSocket
 * upgrades through the SUB-APP instance it was constructed with — and
 * parent-level middleware does not run on that dispatch path. The upgrade
 * handler then read `c.get("tailAuth").scopes` on an undefined auth and
 * crashed: `TypeError: Cannot read properties of undefined (reading 'scopes')`.
 *
 * Pragmatic strategy: we cannot spin up @hono/node-ws against a real HTTP
 * server inside vitest without significant scaffolding. Instead we prove
 * that the auth middleware runs on the sub-app's dispatch path by hitting
 * it with plain `subApp.request(...)` and asserting:
 *
 *   - no master key  → 403 from the auth middleware (NOT a 500 stack trace
 *                       from `auth.scopes` being undefined),
 *   - valid master key → request passes auth (it falls through to the
 *                        non-WS handler; the response is not a 500 either).
 *
 * Both outcomes confirm auth is wired on the sub-app itself, not just the
 * parent. Real WS upgrade testing is left to scripts/smoke-prod.mjs.
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import { createTailEndpoint } from "../src/routes/tail.js";
import { createTailAuthMiddleware } from "../src/middleware/auth.js";
import { LogRingBuffer } from "../src/journal.js";
import { ConnectionTracker } from "../src/lib/connections.js";

const MASTER_KEY = "eqk-tail-test-master-12345";

/** Tagged-template DB stub: every query returns []. */
function fakeDb(): postgres.Sql {
  const fn = ((_strings: TemplateStringsArray, ..._values: unknown[]) =>
    Promise.resolve([])) as unknown as postgres.Sql;
  return fn;
}

function buildSubApp() {
  const db = fakeDb();
  const auth = createTailAuthMiddleware(db, MASTER_KEY);
  const ringBuffer = new LogRingBuffer(10);
  const connections = new ConnectionTracker(db, 5);
  // Don't let the chunked-stream handler try to register the connection
  // against the real DB — stub register so the request resolves without
  // touching Postgres. We never read the returned ActiveConnection in the
  // handler under test, so a minimal cast satisfies the type checker.
  vi.spyOn(connections, "register").mockImplementation(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async () => ({}) as any,
  );

  const { app } = createTailEndpoint({
    db,
    connections,
    ringBuffer,
    keepaliveMs: 15_000,
    maxConnections: 5,
    auth,
  });
  return { app, connections };
}

describe("createTailEndpoint — auth runs on the sub-app dispatch path", () => {
  it("returns 403 (not 500) when no token is presented — auth middleware fires", async () => {
    const { app } = buildSubApp();
    const res = await app.request("/api/tail");
    expect(res.status).toBe(403);
    // Crucially NOT a 500 — that would mean auth was bypassed and the
    // handler crashed reading auth.scopes on undefined.
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/forbidden/i);
  });

  it("does not 500 when a valid master key is presented — auth.scopes is defined inside the handler", async () => {
    const { app } = buildSubApp();
    // Use the query-param token fallback that the auth middleware supports
    // for browser WebSocket clients.
    const res = await app.request(`/api/tail?token=${MASTER_KEY}&service=*&level=info`);
    // The chunked handler returns 200 with a streaming body. We don't need
    // to consume the stream — we just need to confirm no 500 stack trace
    // and that the auth handoff succeeded.
    expect(res.status).not.toBe(500);
    expect(res.status).not.toBe(403);
  });

  it("rejects with 403 when an unknown token is presented — auth middleware refuses without crashing", async () => {
    const { app } = buildSubApp();
    const res = await app.request("/api/tail?token=wrong-token");
    expect(res.status).toBe(403);
  });
});
