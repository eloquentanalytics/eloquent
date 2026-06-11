import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerAdminInspectorRoute } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.11.1 of lib/complete/spec/SPEC.md — GET /v1/admin/jobs operator
 * job inspector. Master-key-only; broader than the caller-visible §5.8
 * status read because it includes request_json and result_json.
 *
 * Filters: status (repeatable), specialist_id, caller_specialist_id.
 * Pagination: before (rfc3339, created_at < before), limit (1..200,
 * default 50).
 *
 * Auth check looks at getAuth(c)?.isMaster (the shared eloquentsurfaces
 * /auth context, SPEC §4). The auth middleware sets eqAuth; in these
 * tests we stub it directly so the route is exercised in isolation.
 */

const CALLER_ID = randomUUID();
const SPECIALIST_ID = randomUUID();

type AuthState =
  | { kind: "master" }
  | { kind: "issued"; callerSpecialistId: string }
  | { kind: "none" };

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: randomUUID(),
    caller_specialist_id: CALLER_ID,
    specialist_id: SPECIALIST_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {
      model: "m",
      specialist_id: SPECIALIST_ID,
      messages: [{ role: "user", content: "hi" }],
    } as JobRow["request_json"],
    status: "pending",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: null,
    deadline_at: new Date(now.getTime() + 600_000),
    created_at: now,
    updated_at: now,
    ...over,
  };
}

/**
 * Mount the admin inspector route with a stub auth middleware that
 * emulates whatever the real middleware would have set.
 */
function createApp(pool: CapturingPool, auth: AuthState) {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    const setter = c as unknown as { set(k: string, v: unknown): void };
    if (auth.kind === "master") {
      setter.set("eqAuth", {
        specialistId: null,
        email: null,
        isMaster: true,
        isOwner: true,
        method: "master",
      });
    } else if (auth.kind === "issued") {
      setter.set("eqAuth", {
        specialistId: auth.callerSpecialistId,
        email: null,
        isMaster: false,
        isOwner: false,
        method: "bearer",
      });
    }
    // kind === "none" leaves eqAuth unset, emulating an unauthenticated request.
    await next();
  });
  registerAdminInspectorRoute(app, { pool: pool as never });
  return app;
}

describe("GET /v1/admin/jobs — auth (§5.11.1)", () => {
  it("returns 401 with no bearer / no auth context", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "none" });

    const res = await app.request("/v1/admin/jobs");
    expect(res.status).toBe(401);
  });

  it("returns 401 with a non-master issued key (callerSpecialistId set, isMaster=false)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, {
      kind: "issued",
      callerSpecialistId: CALLER_ID,
    });

    const res = await app.request("/v1/admin/jobs");
    expect(res.status).toBe(401);
  });

  it("returns 200 with the master flag set", async () => {
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [], rowCount: 0 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs");
    expect(res.status).toBe(200);
    const json: { jobs: unknown[]; next_before: string | null } =
      await res.json();
    expect(json.jobs).toEqual([]);
    expect(json.next_before).toBeNull();
  });
});

describe("GET /v1/admin/jobs — filters (§5.11.1)", () => {
  it("?status=pending&status=in_progress filters to those statuses in a single SELECT", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      "/v1/admin/jobs?status=pending&status=in_progress",
    );
    expect(res.status).toBe(200);

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i);
    expect(select, "inspector should issue a SELECT against jobs").toBeDefined();
    // Either `status = ANY($N)` (with optional ::text[] cast) or
    // `status IN ($N, $M)` is acceptable.
    const hasAny = /status\s*=\s*ANY\s*\(\s*\$\d+(?:::[a-z\[\]]+)?\s*\)/i.test(
      select!.text,
    );
    const hasIn = /status\s+IN\s*\(\s*\$\d+\s*,\s*\$\d+\s*\)/i.test(
      select!.text,
    );
    expect(
      hasAny || hasIn,
      "status filter should use ANY($n) or IN($n,$m), got: " + select!.text,
    ).toBe(true);
    // Both values must be bound.
    const flat = JSON.stringify(select!.values);
    expect(flat).toContain("pending");
    expect(flat).toContain("in_progress");
  });

  it("?specialist_id=<uuid> binds the worker-specialist predicate", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      `/v1/admin/jobs?specialist_id=${SPECIALIST_ID}`,
    );
    expect(res.status).toBe(200);

    const select = pool.findQueryRegex(
      /SELECT \* FROM jobs/i,
      /specialist_id\s*=\s*\$\d+/i,
    );
    expect(select).toBeDefined();
    expect(select!.values).toContain(SPECIALIST_ID);
  });

  it("?caller_specialist_id=<uuid> binds the caller-specialist predicate", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      `/v1/admin/jobs?caller_specialist_id=${CALLER_ID}`,
    );
    expect(res.status).toBe(200);

    const select = pool.findQueryRegex(
      /SELECT \* FROM jobs/i,
      /caller_specialist_id\s*=\s*\$\d+/i,
    );
    expect(select).toBeDefined();
    expect(select!.values).toContain(CALLER_ID);
  });

  it("composes all three filters with AND in one SELECT", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      `/v1/admin/jobs?status=delivered&specialist_id=${SPECIALIST_ID}&caller_specialist_id=${CALLER_ID}`,
    );
    expect(res.status).toBe(200);

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i);
    expect(select).toBeDefined();
    expect(select!.text).toMatch(/specialist_id\s*=\s*\$\d+/i);
    expect(select!.text).toMatch(/caller_specialist_id\s*=\s*\$\d+/i);
    expect(select!.text).toMatch(/status/i);
    // No second SELECT issued — the filters compose, not stack.
    const allSelects = pool.findAllQueriesRegex(/SELECT \* FROM jobs/i);
    expect(allSelects).toHaveLength(1);

    const flat = JSON.stringify(select!.values);
    expect(flat).toContain(SPECIALIST_ID);
    expect(flat).toContain(CALLER_ID);
    expect(flat).toContain("delivered");
  });
});

describe("GET /v1/admin/jobs — pagination (§5.11.1)", () => {
  it("defaults limit to 50", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    await app.request("/v1/admin/jobs");

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i, /LIMIT\s+\$\d+/i);
    expect(select).toBeDefined();
    expect(select!.values).toContain(50);
  });

  it("honors ?limit=10", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    await app.request("/v1/admin/jobs?limit=10");

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i, /LIMIT\s+\$\d+/i);
    expect(select).toBeDefined();
    expect(select!.values).toContain(10);
  });

  it("clamps ?limit=500 to 200", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?limit=500");
    expect(res.status).toBe(200);

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i, /LIMIT\s+\$\d+/i);
    expect(select).toBeDefined();
    expect(select!.values).toContain(200);
    expect(select!.values).not.toContain(500);
  });

  it("?before=<rfc3339> binds created_at < $N", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    const before = "2026-01-01T00:00:00.000Z";
    await app.request(`/v1/admin/jobs?before=${encodeURIComponent(before)}`);

    const select = pool.findQueryRegex(
      /SELECT \* FROM jobs/i,
      /created_at\s*<\s*\$\d+/i,
    );
    expect(select).toBeDefined();
    // Value may be a Date or the string; both are acceptable.
    const flat = JSON.stringify(
      select!.values.map((v) => (v instanceof Date ? v.toISOString() : v)),
    );
    expect(flat).toContain("2026-01-01T00:00:00.000Z");
  });

  it("returns null next_before when the page is short of limit", async () => {
    const a = rowAt({ status: "pending" });
    const b = rowAt({ status: "delivered" });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [a, b], rowCount: 2 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?limit=10");
    expect(res.status).toBe(200);
    const json: { jobs: unknown[]; next_before: string | null } =
      await res.json();
    expect(json.jobs).toHaveLength(2);
    expect(json.next_before).toBeNull();
  });

  it("returns last row's created_at as next_before when page == limit", async () => {
    const t1 = new Date("2026-03-01T00:00:00.000Z");
    const t2 = new Date("2026-02-01T00:00:00.000Z");
    const r1 = rowAt({ created_at: t1 });
    const r2 = rowAt({ created_at: t2 });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [r1, r2], rowCount: 2 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?limit=2");
    expect(res.status).toBe(200);
    const json: { jobs: unknown[]; next_before: string | null } =
      await res.json();
    expect(json.jobs).toHaveLength(2);
    expect(json.next_before).toBe(t2.toISOString());
  });
});

describe("GET /v1/admin/jobs — validation (§5.11.1)", () => {
  it("returns 400 for ?status=banana (unknown enum value)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?status=banana");
    expect(res.status).toBe(400);
  });

  it("returns 400 for ?specialist_id=not-a-uuid", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?specialist_id=not-a-uuid");
    expect(res.status).toBe(400);
  });

  it("returns 400 for ?caller_specialist_id=not-a-uuid", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      "/v1/admin/jobs?caller_specialist_id=not-a-uuid",
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for ?before=not-a-timestamp", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?before=not-a-timestamp");
    expect(res.status).toBe(400);
  });

  it("returns 400 for ?limit=-1", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs?limit=-1");
    expect(res.status).toBe(400);
  });
});

describe("GET /v1/admin/jobs — body shape (§5.11.1)", () => {
  it("returns { jobs, next_before } including request_json and result_json", async () => {
    const delivered = rowAt({
      status: "delivered",
      result_json: {
        id: "chatcmpl-1",
        object: "chat.completion",
        choices: [{ message: { role: "assistant", content: "hi" } }],
      } as never,
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [delivered], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "master" });

    const res = await app.request("/v1/admin/jobs");
    expect(res.status).toBe(200);
    const json: {
      jobs: Array<Record<string, unknown>>;
      next_before: string | null;
    } = await res.json();
    expect(json.jobs).toHaveLength(1);
    const row = json.jobs[0];
    expect(row).toHaveProperty("id", delivered.id);
    expect(row).toHaveProperty("status", "delivered");
    // Operator visibility — both bodies are returned in full.
    expect(row).toHaveProperty("request_json");
    expect(row).toHaveProperty("result_json");
    expect((row.result_json as { id: string }).id).toBe("chatcmpl-1");
  });

  it("orders SELECT by created_at DESC (newest-first)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, { kind: "master" });

    await app.request("/v1/admin/jobs");

    const select = pool.findQueryRegex(/SELECT \* FROM jobs/i);
    expect(select).toBeDefined();
    expect(select!.text).toMatch(/ORDER BY\s+created_at\s+DESC/i);
  });
});
