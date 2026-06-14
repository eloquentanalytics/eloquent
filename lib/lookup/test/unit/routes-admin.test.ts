import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { createAdminRoutes } from "../../src/routes/admin.js";
import type { KeyStore, InsertAssessmentInput } from "../../src/lib/store.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { EQ_AUTH_KEY } from "eloquentsurfaces/auth";

const BASE = "http://localhost";

function buildApp(store: KeyStore, opts: { isMaster?: boolean } = {}): Hono {
  const isMaster = opts.isMaster ?? true;
  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    c.set(EQ_AUTH_KEY as "eqAuth", {
      specialistId: isMaster ? null : "spec-1",
      email: null,
      isOwner: true,
      isMaster,
      method: isMaster ? "master" : "bearer",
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
    const store = createMemoryKeyStore();
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "POST", "/api/admin/import", { items: [] });
    expect(status).toBe(403);
  });

  it("returns 400 on empty items", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "POST", "/api/admin/import", { items: [] });
    expect(status).toBe(400);
  });

  it("imports keys with halflife + refresh interval and seed assessments", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      items: [
        {
          key: "ads:google_ads:cpc",
          halflife_hours: 168,
          refresh_interval_hours: 24,
          assessments: [
            {
              value: "8.86",
              confidence: 0.95,
              source: "import",
              reasoning: "Q1 2026 benchmark",
              assessed_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    });
    expect(status).toBe(200);
    expect(body.keys_imported).toBe(1);
    expect(body.assessments_imported).toBe(1);
    expect(body.errors).toHaveLength(0);

    const k = await store.getKey("ads:google_ads:cpc");
    expect(k?.halflifeHours).toBe(168);
    expect(k?.refreshIntervalHours).toBe(24);
    const history = await store.listAssessments({
      key: "ads:google_ads:cpc",
      limit: 10,
      offset: 0,
    });
    expect(history[0]!.value).toBe("8.86");
    expect(history[0]!.source).toBe("import");
  });

  it("collects per-item errors without failing the whole batch", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      items: [
        { key: "ok", assessments: [{ value: "1" }] },
        { key: "", assessments: [] },
        { key: "bad-conf", assessments: [{ value: "1", confidence: 99 }] },
      ],
    });
    expect(status).toBe(200);
    expect(body.keys_imported).toBe(2);
    expect(body.assessments_imported).toBe(1);
    expect(body.errors.length).toBeGreaterThan(0);
  });
});

// §4.3: assessments are auto-flagged as outliers at insert time when a numeric
// value is more than 3σ from the running mean of prior non-outlier assessments,
// with no exemption for imports.
describe("POST /api/admin/import — outlier auto-flagging (§4.3)", () => {
  /**
   * Build a spy store: wraps createMemoryKeyStore so we can record every
   * isOutlier argument that arrives at insertAssessment.
   */
  function buildSpyStore(): { store: KeyStore; capturedIsOutlier: (boolean | undefined)[] } {
    const inner = createMemoryKeyStore();
    const capturedIsOutlier: (boolean | undefined)[] = [];
    const store: KeyStore = {
      ...inner,
      async insertAssessment(input: InsertAssessmentInput) {
        capturedIsOutlier.push(input.isOutlier);
        return inner.insertAssessment(input);
      },
    };
    return { store, capturedIsOutlier };
  }

  it("flags an outlier value as isOutlier=true on import", async () => {
    const { store, capturedIsOutlier } = buildSpyStore();

    // Seed a tight non-outlier baseline directly in the store so
    // listAssessments returns them before the import POSTed values.
    const baseline = ["10", "10", "11", "9"];
    for (const v of baseline) {
      await store.insertAssessment({ key: "metric:a", value: v, confidence: 1, source: "manual" });
    }
    // Reset the spy captures so only the import's calls are recorded.
    capturedIsOutlier.length = 0;

    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      items: [
        {
          key: "metric:a",
          assessments: [
            // "100000" is wildly above the baseline mean of ~10; must be outlier.
            { value: "100000" },
          ],
        },
      ],
    });

    expect(status).toBe(200);
    expect(body.assessments_imported).toBe(1);
    // The route must have passed isOutlier=true to insertAssessment.
    expect(capturedIsOutlier).toHaveLength(1);
    expect(capturedIsOutlier[0]).toBe(true);
  });

  it("does not flag an in-range value as outlier on import", async () => {
    const { store, capturedIsOutlier } = buildSpyStore();

    const baseline = ["10", "10", "11", "9"];
    for (const v of baseline) {
      await store.insertAssessment({ key: "metric:b", value: v, confidence: 1, source: "manual" });
    }
    capturedIsOutlier.length = 0;

    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/admin/import", {
      items: [
        {
          key: "metric:b",
          assessments: [
            // "10" sits exactly at the baseline mean; must NOT be flagged.
            { value: "10" },
          ],
        },
      ],
    });

    expect(status).toBe(200);
    expect(body.assessments_imported).toBe(1);
    expect(capturedIsOutlier).toHaveLength(1);
    expect(capturedIsOutlier[0]).toBe(false);
  });
});

describe("GET /api/admin/stats", () => {
  it("returns aggregate counts", async () => {
    const store = createMemoryKeyStore();
    await store.insertAssessment({ key: "a", value: "1", confidence: 1, source: "llm" });
    await store.insertAssessment({ key: "a", value: "1", confidence: 1, source: "manual" });
    await store.insertAssessment({ key: "b", value: "1", confidence: 1, source: "import" });
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "GET", "/api/admin/stats");
    expect(status).toBe(200);
    expect(body.key_count).toBe(2);
    expect(body.assessment_count).toBe(3);
    expect(body.sources.llm).toBe(1);
    expect(body.sources.manual).toBe(1);
    expect(body.sources.import).toBe(1);
  });

  it("rejects non-master callers", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "GET", "/api/admin/stats");
    expect(status).toBe(403);
  });
});
