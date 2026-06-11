import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { EQ_AUTH_KEY } from "eloquentsurfaces/auth";
import { createAdminRoutes } from "../../src/routes/admin.js";
import type { ListStore } from "../../src/lib/store.js";
import { createMemoryListStore } from "../_memory-store.js";

const BASE = "http://localhost";

/**
 * Stub auth middleware for admin route unit tests. Sets the shared `eqAuth`
 * context key (auth.md §3.3) rather than the legacy per-service keys that
 * were retired at eloquentsurfaces/auth adoption.
 */
function buildApp(store: ListStore, opts: { isMaster?: boolean } = {}): Hono {
  const isMaster = opts.isMaster ?? true;
  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    c.set(EQ_AUTH_KEY, {
      specialistId: isMaster ? null : "spec-1",
      email: null,
      isMaster,
      isOwner: true,
      method: "master" as const,
    });
    await next();
  });
  app.route("/", createAdminRoutes({ store }));
  return app;
}

async function jsonRequest(
  app: Hono,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await app.fetch(new Request(`${BASE}${path}`, init));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("POST /api/admin/import", () => {
  it("rejects non-master callers", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "POST", "/api/admin/import", {
      lists: [],
    });
    expect(status).toBe(403);
  });

  it("returns 400 on an empty lists array", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "POST", "/api/admin/import", {
      lists: [],
    });
    expect(status).toBe(400);
  });

  it("imports a list with its four prompts and seed items", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      lists: [
        {
          slug: "topics",
          title: "Topics",
          definition: "A topic is …",
          discovery: "Find topics …",
          dedup: "Topics match when …",
          removal: "Remove a topic when …",
          refresh_interval_hours: 24,
          removal_interval_hours: 168,
          items: [
            { label: "Quantum sensing", status: "confirmed" },
            { label: "Photon optics", status: "confirmed" },
          ],
        },
      ],
    });
    expect(status).toBe(200);
    expect(body.lists_imported).toBe(1);
    expect(body.items_imported).toBe(2);
    expect(body.errors).toHaveLength(0);

    const list = await store.getList("topics");
    expect(list?.refreshIntervalHours).toBe(24);
    expect(list?.removalIntervalHours).toBe(168);
  });

  it("collects per-list errors without failing the whole batch", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      lists: [
        {
          slug: "ok",
          title: "Ok",
          definition: "d",
          discovery: "d",
          dedup: "d",
          removal: "d",
        },
        {
          slug: "missing-removal",
          title: "Missing",
          definition: "d",
          discovery: "d",
          dedup: "d",
        },
        {
          slug: "",
          title: "Bad slug",
          definition: "d",
          discovery: "d",
          dedup: "d",
          removal: "d",
        },
      ],
    });
    expect(status).toBe(200);
    expect(body.lists_imported).toBe(1);
    expect(body.errors.length).toBeGreaterThan(0);
  });
});

describe("GET /api/admin/stats", () => {
  it("returns aggregate counts via store.getStats", async () => {
    const store = createMemoryListStore();
    await store.createList({
      slug: "a",
      title: "A",
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });
    await store.insertItem({ slug: "a", label: "one", status: "confirmed" });

    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "GET", "/api/admin/stats");
    expect(status).toBe(200);
    expect(body.list_count).toBe(1);
    expect(body.item_count).toBe(1);
    expect(typeof body.candidate_count).toBe("number");
    expect(typeof body.vote_count).toBe("number");
    expect(typeof body.total_cost_usd).toBe("number");
  });

  it("rejects non-master callers", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "GET", "/api/admin/stats");
    expect(status).toBe(403);
  });
});
