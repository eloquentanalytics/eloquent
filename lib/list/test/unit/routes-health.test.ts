import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { createHealthRoutes } from "../../src/routes/health.js";

// Minimal fake `postgres.Sql` — only the SELECT 1 tagged-template call
// is exercised by the health route. The cast through `unknown` lets us
// hand a stand-in to a strictly-typed parameter without dragging in the
// real postgres types or a live connection.
const fakeOkDb = (async () => [{ ok: 1 }]) as unknown as Parameters<
  typeof createHealthRoutes
>[0];
const fakeFailingDb = (async () => {
  throw new Error("db down");
}) as unknown as Parameters<typeof createHealthRoutes>[0];

const BASE = "http://localhost";

describe("GET /health", () => {
  it("returns 200 with db=up when the probe succeeds", async () => {
    const app = new Hono().route("/", createHealthRoutes(fakeOkDb));
    const res = await app.fetch(new Request(`${BASE}/health`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.service).toBe("list");
    expect(body.db).toBe("up");
    expect(typeof body.timestamp).toBe("string");
  });

  it("returns 200 with db=down when the probe throws", async () => {
    const app = new Hono().route("/", createHealthRoutes(fakeFailingDb));
    const res = await app.fetch(new Request(`${BASE}/health`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.db).toBe("down");
  });

  it("requires no Authorization header", async () => {
    const app = new Hono().route("/", createHealthRoutes(fakeOkDb));
    const res = await app.fetch(new Request(`${BASE}/health`));
    expect(res.status).toBe(200);
  });
});
