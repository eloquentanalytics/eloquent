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

describe("DELETE /api/list/:slug/feedback", () => {
  /** Seed a list + one item, returning the item id for use in feedback. */
  async function seedList(store: ListStore, slug: string) {
    await store.createList({
      slug,
      title: slug,
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });
    const item = await store.insertItem({ slug, label: "item-1", status: "confirmed" });
    return item.id;
  }

  it("returns 400 when ?before is missing", async () => {
    const store = createMemoryListStore();
    await seedList(store, "tech");
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "DELETE", "/api/list/tech/feedback");
    expect(status).toBe(400);
    expect(body.error).toMatch(/before/i);
  });

  it("returns 400 when ?before is not a valid timestamp", async () => {
    const store = createMemoryListStore();
    await seedList(store, "tech");
    const app = buildApp(store);
    const { status, body } = await jsonRequest(
      app,
      "DELETE",
      "/api/list/tech/feedback?before=not-a-date",
    );
    expect(status).toBe(400);
    expect(body.error).toMatch(/invalid/i);
  });

  it("returns 404 when the slug does not exist", async () => {
    const store = createMemoryListStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(
      app,
      "DELETE",
      "/api/list/no-such-slug/feedback?before=2025-01-01T00:00:00.000Z",
    );
    expect(status).toBe(404);
  });

  it("returns 200 with deleted count and does not return 501", async () => {
    const store = createMemoryListStore();
    const itemId = await seedList(store, "tech");
    await store.insertFeedback({ slug: "tech", itemId, verdict: "good" });
    const app = buildApp(store);
    const before = new Date(Date.now() + 60_000).toISOString();
    const { status, body } = await jsonRequest(
      app,
      "DELETE",
      `/api/list/tech/feedback?before=${encodeURIComponent(before)}`,
    );
    expect(status).toBe(200);
    expect(typeof body.deleted).toBe("number");
    expect(body.slug).toBe("tech");
  });

  it("only deletes events older than the before threshold", async () => {
    // Use a mutable clock so we can stamp old vs new events precisely.
    let clockMs = new Date("2025-01-01T00:00:00.000Z").getTime();
    const store = createMemoryListStore(() => new Date(clockMs));
    const itemId = await seedList(store, "tech");

    // Insert two "old" events at T=0
    await store.insertFeedback({ slug: "tech", itemId, verdict: "good" });
    await store.insertFeedback({ slug: "tech", itemId, verdict: "bad" });

    // Advance clock to T+2h for "new" events
    clockMs += 2 * 60 * 60 * 1000;
    await store.insertFeedback({ slug: "tech", itemId, verdict: "good" });

    // Purge everything before T+1h — should remove the 2 old events only
    const cutoff = new Date("2025-01-01T01:00:00.000Z").toISOString();
    const app = buildApp(store);
    const { status, body } = await jsonRequest(
      app,
      "DELETE",
      `/api/list/tech/feedback?before=${encodeURIComponent(cutoff)}`,
    );

    expect(status).toBe(200);
    expect(body.deleted).toBe(2);

    // A cutoff before all remaining events should delete 0
    const earlyBefore = new Date("2025-01-01T00:00:00.000Z").toISOString();
    const { body: body2 } = await jsonRequest(
      app,
      "DELETE",
      `/api/list/tech/feedback?before=${encodeURIComponent(earlyBefore)}`,
    );
    expect(body2.deleted).toBe(0);
  });
});
