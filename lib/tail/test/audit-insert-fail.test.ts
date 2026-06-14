/**
 * Audit INSERT failure → stream close (SPEC §7.2, D11 bugfix).
 *
 * Owner decision 2026-06-14: if the audit INSERT into tail.connections
 * fails, the transport must be closed (fail closed). An un-audited stream
 * must never be left open and invisible to broadcast / GET /api/connections.
 *
 * The existing ws-smoke.test.ts mocks `connections.register` to a no-op.
 * This suite does NOT mock register. Instead it wires a real ConnectionTracker
 * whose db rejects on INSERT INTO tail.connections, then hits the SSE and
 * chunked routes through the real Hono sub-app and asserts the response body
 * is closed within a short deadline rather than left permanently open.
 *
 * Failure signal on current (buggy) source:
 *   The `.catch(() => {})` swallow keeps controller.close() from running, so
 *   the ReadableStream never terminates — the race resolves "still-open".
 *
 * Pass signal after the fix:
 *   The catch handler calls close() → controller.close() → the ReadableStream
 *   ends → the reader.read() promise resolves with {done:true} — the race
 *   resolves "closed".
 */

import { describe, it, expect } from "vitest";
import type postgres from "postgres";
import { createTailEndpoint } from "../src/routes/tail.js";
import { createTailAuthMiddleware } from "../src/middleware/auth.js";
import { LogRingBuffer } from "../src/journal.js";
import { ConnectionTracker } from "../src/lib/connections.js";

const MASTER_KEY = "eqk-tail-test-master-12345";

/**
 * A postgres.Sql-shaped tagged-template stub that:
 *   - returns [] for any auth lookup (SELECT from tail.whitelist)
 *   - rejects with a simulated DB error for INSERT INTO tail.connections
 *
 * This means auth middleware passes (master key path skips whitelist lookup
 * entirely), but ConnectionTracker.register()'s audit INSERT throws.
 */
function makeAuditFailDb(): postgres.Sql {
  const fn = ((strings: TemplateStringsArray, ..._values: unknown[]) => {
    const text = strings.join("?");
    if (text.includes("INSERT INTO tail.connections")) {
      return Promise.reject(new Error("simulated audit DB failure"));
    }
    // All other queries (whitelist SELECTs, etc.) return empty rows.
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  return fn;
}

/**
 * Build the tail sub-app with a real ConnectionTracker backed by the
 * audit-failing DB. The auth middleware uses the master key path so no
 * whitelist lookup is needed — the master key bypasses path 2 & 3.
 */
function buildSubApp() {
  const db = makeAuditFailDb();
  const auth = createTailAuthMiddleware(db, MASTER_KEY);
  const ringBuffer = new LogRingBuffer(10);
  // Real tracker — register is NOT mocked. The DB stub above makes the
  // INSERT INTO tail.connections reject, so register() will reject too.
  const connections = new ConnectionTracker(db, 5);

  const { app } = createTailEndpoint({
    db,
    connections,
    ringBuffer,
    keepaliveMs: 30_000,
    maxConnections: 5,
    auth,
  });
  return { app, connections };
}

/**
 * Read from a ReadableStream body until either the first chunk arrives
 * (done === true means the stream closed cleanly with no data chunks) or a
 * timeout fires.
 *
 * Returns "closed" if the stream terminates (done=true or done=false with the
 * read resolving) before the deadline, "still-open" otherwise.
 *
 * For the fail-closed fix: close() calls controller.close() which ends the
 * ReadableStream immediately. The reader.read() call resolves with done=true
 * (no data emitted before the close). The race therefore resolves "closed"
 * well within 200 ms.
 *
 * On the buggy source: .catch(() => {}) runs, close() is never called, the
 * ReadableStream stays open indefinitely, and the race resolves "still-open"
 * after the deadline.
 */
async function raceStreamClose(
  body: ReadableStream<Uint8Array>,
  deadlineMs = 300,
): Promise<"closed" | "still-open"> {
  const reader = body.getReader();
  return Promise.race<"closed" | "still-open">([
    reader.read().then(() => "closed"),
    new Promise<"still-open">((resolve) =>
      setTimeout(() => resolve("still-open"), deadlineMs),
    ),
  ]).finally(() => {
    reader.releaseLock();
  });
}

describe("audit INSERT failure — fail closed (D11)", () => {
  it("closes the SSE stream when the connection audit INSERT fails", async () => {
    const { app } = buildSubApp();

    const res = await app.request(
      `/api/tail?token=${MASTER_KEY}&service=*&level=info`,
      { headers: { accept: "text/event-stream" } },
    );

    // Auth should succeed (master key) and isFull=false, so we reach the SSE path.
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    // The stream body must close after the audit INSERT rejects.
    // On buggy source: "still-open" — the .catch(() => {}) swallows the
    // rejection and controller.close() is never called.
    // After the fix: "closed" — the catch handler calls close() which calls
    // controller.close(), ending the ReadableStream.
    const result = await raceStreamClose(res.body!);
    expect(result).toBe("closed");
  });

  it("closes the chunked NDJSON stream when the connection audit INSERT fails", async () => {
    const { app } = buildSubApp();

    const res = await app.request(
      `/api/tail?token=${MASTER_KEY}&service=*&level=info`,
      // No accept header → chunked NDJSON transport
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");

    const result = await raceStreamClose(res.body!);
    expect(result).toBe("closed");
  });

  it("does not add the connection to the tracker when the audit INSERT fails", async () => {
    // This is already true in the current source (register rejects before
    // calling this.connections.set), but we lock it in for both transports.
    const { app, connections } = buildSubApp();

    await app.request(
      `/api/tail?token=${MASTER_KEY}&service=*&level=info`,
      { headers: { accept: "text/event-stream" } },
    );

    // Give the async register().catch() handler a tick to settle.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connections.count).toBe(0);
  });
});
