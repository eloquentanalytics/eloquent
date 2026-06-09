/**
 * Health route honesty (SPEC §8.1, bug task 70).
 *
 * The previous /health implementation reported `journal: "following"` for
 * any non-null JournalReader handle, ignoring whether the spawned child
 * was actually alive. This suite locks in the three-state response and
 * the degraded/503 flip so a future regression cannot reintroduce
 * "silent dark".
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import type postgres from "postgres";
import { createHealthRoutes } from "../src/routes/health.js";

/** Tagged-template stub that pretends `SELECT 1` succeeds. */
function fakeDb(): postgres.Sql {
  const fn = ((_strings: TemplateStringsArray, ..._values: unknown[]) =>
    Promise.resolve([{ "?column?": 1 }])) as unknown as postgres.Sql;
  return fn;
}

/** Tagged-template stub that throws — simulates Postgres unreachable. */
function brokenDb(): postgres.Sql {
  const fn = ((_strings: TemplateStringsArray, ..._values: unknown[]) =>
    Promise.reject(new Error("connection refused"))) as unknown as postgres.Sql;
  return fn;
}

function mount(
  reader: { running: boolean } | null,
  db: postgres.Sql = fakeDb(),
): Hono {
  const app = new Hono();
  app.route("/", createHealthRoutes(db, reader));
  return app;
}

async function getHealth(app: Hono): Promise<{
  status: number;
  body: {
    status: string;
    service: string;
    db: string;
    journal: string;
    timestamp: string;
  };
}> {
  const res = await app.request("/health");
  return {
    status: res.status,
    body: (await res.json()) as {
      status: string;
      service: string;
      db: string;
      journal: string;
      timestamp: string;
    },
  };
}

describe("GET /health — journal state", () => {
  it("returns journal:'following' and status:'ok' (200) when reader.running is true", async () => {
    const app = mount({ running: true });
    const { status, body } = await getHealth(app);
    expect(status).toBe(200);
    expect(body.journal).toBe("following");
    expect(body.status).toBe("ok");
    expect(body.service).toBe("tail");
    expect(body.db).toBe("ok");
  });

  it("returns journal:'stopped' and status:'degraded' (503) when reader exists but running is false", async () => {
    const app = mount({ running: false });
    const { status, body } = await getHealth(app);
    expect(status).toBe(503);
    expect(body.journal).toBe("stopped");
    expect(body.status).toBe("degraded");
  });

  it("returns journal:'unavailable' and status:'ok' (200) when no reader was constructed", async () => {
    const app = mount(null);
    const { status, body } = await getHealth(app);
    expect(status).toBe(200);
    expect(body.journal).toBe("unavailable");
    expect(body.status).toBe("ok");
  });

  it("surfaces db:'error' when the SELECT 1 probe rejects", async () => {
    const app = mount({ running: true }, brokenDb());
    const { status, body } = await getHealth(app);
    // db failure does not (yet) flip overall status — only journal state does.
    expect(status).toBe(200);
    expect(body.db).toBe("error");
    expect(body.journal).toBe("following");
  });
});
