import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { createLookupRoutes, parseDurationToHours } from "../../src/routes/lookup.js";
import { createAssessor } from "../../src/lib/assess.js";
import type { Assessor } from "../../src/lib/assess.js";
import type { KeyStore } from "../../src/lib/store.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { createFakeCompleteClient } from "../_fake-complete.js";
import { EQ_AUTH_KEY } from "eloquentsurfaces/auth";

const BASE = "http://localhost";

interface BuildOpts {
  isMaster?: boolean;
  assessor?: Assessor;
}

// The auth middleware is bypassed in these unit tests; we mount a tiny
// stand-in middleware in front that sets the shared eqAuth context key,
// so `requireMaster` (which reads getAuth(c)?.isMaster) can be exercised
// end-to-end without a real DB.
function buildApp(store: KeyStore, opts: BuildOpts = {}): Hono {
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
  app.route("/", createLookupRoutes({ store, assessor: opts.assessor }));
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

describe("parseDurationToHours", () => {
  it("parses common units", () => {
    expect(parseDurationToHours("24h")).toBe(24);
    expect(parseDurationToHours("7d")).toBe(168);
    expect(parseDurationToHours("1w")).toBe(168);
    expect(parseDurationToHours("30m")).toBe(0.5);
    expect(parseDurationToHours("3600s")).toBe(1);
    expect(parseDurationToHours("1.5h")).toBe(1.5);
  });

  it("returns null for invalid input", () => {
    expect(parseDurationToHours("nope")).toBe(null);
    expect(parseDurationToHours("24")).toBe(null);
    expect(parseDurationToHours("24y")).toBe(null);
  });
});

describe("GET /api/lookup/:key", () => {
  let store: KeyStore;

  beforeEach(() => {
    store = createMemoryKeyStore();
  });

  it("returns null for an unknown key", async () => {
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "GET", "/api/lookup/missing");
    expect(status).toBe(200);
    expect(body.value).toBe(null);
    expect(body.confidence).toBe(0);
    expect(body.assessed_at).toBe(null);
    expect(body.assessment_count).toBe(0);
  });

  it("picks the most recent non-outlier assessment", async () => {
    await store.insertAssessment({
      key: "k",
      value: "old",
      confidence: 0.9,
      source: "llm",
      assessedAt: new Date("2026-06-01T00:00:00Z"),
    });
    await store.insertAssessment({
      key: "k",
      value: "new",
      confidence: 0.8,
      source: "llm",
      assessedAt: new Date("2026-06-02T00:00:00Z"),
    });
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "GET", "/api/lookup/k");
    expect(status).toBe(200);
    expect(body.value).toBe("new");
    expect(body.confidence).toBe(0.8);
    expect(body.assessment_count).toBe(2);
  });

  it("respects the confidence threshold", async () => {
    await store.insertAssessment({
      key: "k",
      value: "weak",
      confidence: 0.3,
      source: "llm",
    });
    const app = buildApp(store);
    const { body } = await jsonRequest(app, "GET", "/api/lookup/k?confidence=0.5");
    expect(body.value).toBe(null);
    expect(body.confidence).toBe(0);
  });

  it("rejects an out-of-range confidence", async () => {
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "GET", "/api/lookup/k?confidence=2");
    expect(status).toBe(400);
  });

  it("records the prompt to history even when no assessment is triggered", async () => {
    const app = buildApp(store);
    await jsonRequest(app, "GET", "/api/lookup/k?prompt=What+is+the+CPC");
    const prompts = await store.listPrompts("k");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).toBe("What is the CPC");
  });

  it("does not duplicate a prompt whose hash matches", async () => {
    const app = buildApp(store);
    await jsonRequest(app, "GET", "/api/lookup/k?prompt=Same");
    await jsonRequest(app, "GET", "/api/lookup/k?prompt=Same");
    const prompts = await store.listPrompts("k");
    expect(prompts).toHaveLength(1);
  });
});

describe("POST /api/lookup/:key (manual write)", () => {
  let store: KeyStore;

  beforeEach(() => {
    store = createMemoryKeyStore();
  });

  it("writes a manual assessment with default confidence 1.0", async () => {
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "POST", "/api/lookup/k", {
      value: "8.86",
      reasoning: "from spec",
    });
    expect(status).toBe(201);
    expect(body.assessment.value).toBe("8.86");
    expect(body.assessment.confidence).toBe(1);
    expect(body.assessment.source).toBe("manual");
    expect(body.assessment.reasoning).toBe("from spec");
  });

  it("rejects writes without a master key", async () => {
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "POST", "/api/lookup/k", { value: "x" });
    expect(status).toBe(403);
  });

  it("rejects an invalid body", async () => {
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "POST", "/api/lookup/k", { value: "" });
    expect(status).toBe(400);
  });

  it("auto-flags a numeric outlier against the existing history", async () => {
    await store.insertAssessment({ key: "k", value: "10", confidence: 1, source: "llm" });
    await store.insertAssessment({ key: "k", value: "11", confidence: 1, source: "llm" });
    await store.insertAssessment({ key: "k", value: "9", confidence: 1, source: "llm" });
    const app = buildApp(store);
    const { body } = await jsonRequest(app, "POST", "/api/lookup/k", {
      value: "10000",
      confidence: 1,
    });
    expect(body.assessment.is_outlier).toBe(true);
  });

  it("subsequent GET ignores the outlier write", async () => {
    await store.insertAssessment({
      key: "k",
      value: "10",
      confidence: 0.9,
      source: "llm",
      assessedAt: new Date("2026-06-01T00:00:00Z"),
    });
    await store.insertAssessment({
      key: "k",
      value: "10",
      confidence: 0.9,
      source: "llm",
      assessedAt: new Date("2026-06-02T00:00:00Z"),
    });
    await store.insertAssessment({
      key: "k",
      value: "10",
      confidence: 0.9,
      source: "llm",
      assessedAt: new Date("2026-06-03T00:00:00Z"),
    });
    const app = buildApp(store);
    // The newest write is a numeric outlier and should be flagged.
    await jsonRequest(app, "POST", "/api/lookup/k", { value: "10000", confidence: 1 });
    const { body } = await jsonRequest(app, "GET", "/api/lookup/k");
    expect(body.value).toBe("10");
  });
});

describe("PATCH /api/lookup/:key", () => {
  it("updates the halflife and refresh interval", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "k" });
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "PATCH", "/api/lookup/k", {
      halflife_hours: 168,
      refresh_interval_hours: 24,
    });
    expect(status).toBe(200);
    expect(body.key.halflife_hours).toBe(168);
    expect(body.key.refresh_interval_hours).toBe(24);
  });
});

describe("DELETE /api/lookup/:key", () => {
  it("removes the key and returns 200", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "k" });
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "DELETE", "/api/lookup/k");
    expect(status).toBe(200);
    expect(body.deleted).toBe(true);
    expect(await store.getKey("k")).toBe(null);
  });

  it("returns 404 for an unknown key", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "DELETE", "/api/lookup/missing");
    expect(status).toBe(404);
  });

  it("rejects deletes without a master key", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "k" });
    const app = buildApp(store, { isMaster: false });
    const { status } = await jsonRequest(app, "DELETE", "/api/lookup/k");
    expect(status).toBe(403);
  });
});

describe("GET /api/lookup/:key/history", () => {
  it("returns assessments newest-first", async () => {
    const store = createMemoryKeyStore();
    await store.insertAssessment({
      key: "k",
      value: "a",
      confidence: 1,
      source: "llm",
      assessedAt: new Date("2026-06-01T00:00:00Z"),
    });
    await store.insertAssessment({
      key: "k",
      value: "b",
      confidence: 1,
      source: "llm",
      assessedAt: new Date("2026-06-02T00:00:00Z"),
    });
    const app = buildApp(store);
    const { status, body } = await jsonRequest(app, "GET", "/api/lookup/k/history");
    expect(status).toBe(200);
    expect(body.assessments).toHaveLength(2);
    expect(body.assessments[0].value).toBe("b");
    expect(body.assessments[1].value).toBe("a");
  });

  it("clamps limit to the max (100)", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { body } = await jsonRequest(app, "GET", "/api/lookup/k/history?limit=999");
    expect(body.limit).toBe(100);
  });
});

describe("GET /api/lookup", () => {
  it("lists keys and supports a prefix filter", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "ads:google_ads:cpc" });
    await store.upsertKey({ key: "ads:meta:cpc" });
    await store.upsertKey({ key: "models:claude:ctx" });
    const app = buildApp(store);

    const all = await jsonRequest(app, "GET", "/api/lookup");
    expect(all.body.keys).toHaveLength(3);

    const adsOnly = await jsonRequest(app, "GET", "/api/lookup?prefix=ads:");
    expect(adsOnly.body.keys).toHaveLength(2);
  });
});

describe("GET /api/lookup/:key with assessor (trigger logic)", () => {
  it("triggers a sync assessment when the key is new and a prompt is provided", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient(
      '{"value":"new-llm-value","confidence":0.9,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { status, body } = await jsonRequest(
      app,
      "GET",
      "/api/lookup/k?prompt=What+is+x",
    );
    expect(status).toBe(200);
    expect(body.value).toBe("new-llm-value");
    expect(body.confidence).toBe(0.9);
    expect(complete.calls).toHaveLength(1);
  });

  it("does not trigger when the picker already clears the threshold", async () => {
    const store = createMemoryKeyStore();
    await store.insertAssessment({
      key: "k",
      value: "existing",
      confidence: 0.9,
      source: "llm",
    });
    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { body } = await jsonRequest(app, "GET", "/api/lookup/k?confidence=0.5");
    expect(body.value).toBe("existing");
    expect(complete.calls).toHaveLength(0);
  });

  it("triggers when the picker returns null and a prompt is in history", async () => {
    const store = createMemoryKeyStore();
    await store.recordPrompt("k", "stored prompt", "h1");
    await store.insertAssessment({
      key: "k",
      value: "weak",
      confidence: 0.3,
      source: "llm",
    });
    const complete = createFakeCompleteClient(
      '{"value":"strong","confidence":0.95,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { body } = await jsonRequest(app, "GET", "/api/lookup/k?confidence=0.7");
    expect(body.value).toBe("strong");
    expect(complete.calls).toHaveLength(1);
    // The historical prompt was reused.
    expect(complete.calls[0]!.userPrompt).toBe("stored prompt");
  });

  it("triggers when max_age exceeds the last assessment timestamp", async () => {
    const store = createMemoryKeyStore();
    await store.recordPrompt("k", "p", "h1");
    await store.insertAssessment({
      key: "k",
      value: "old",
      confidence: 1,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });
    const complete = createFakeCompleteClient(
      '{"value":"fresh","confidence":0.9,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { body } = await jsonRequest(app, "GET", "/api/lookup/k?max_age=24h");
    expect(body.value).toBe("fresh");
    expect(complete.calls).toHaveLength(1);
  });

  it("rejects an invalid max_age", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "GET", "/api/lookup/k?max_age=bananas");
    expect(status).toBe(400);
  });

  it("returns current state immediately when sync=false (assessment runs in the background)", async () => {
    const store = createMemoryKeyStore();
    await store.recordPrompt("k", "p", "h1");
    const complete = createFakeCompleteClient(
      '{"value":"bg","confidence":0.9,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { status, body } = await jsonRequest(
      app,
      "GET",
      "/api/lookup/k?confidence=0.7&sync=false",
    );
    expect(status).toBe(200);
    // No existing assessment → response value is null.
    expect(body.value).toBe(null);
    // But the assess kicks off in the background. Drain the queue by
    // letting setImmediate fire.
    await new Promise((r) => setImmediate(r));
    expect(complete.calls).toHaveLength(1);
  });
});

describe("POST /api/lookup/:key/assess", () => {
  it("returns 503 when no assessor is configured", async () => {
    const store = createMemoryKeyStore();
    const app = buildApp(store);
    const { status } = await jsonRequest(app, "POST", "/api/lookup/k/assess");
    expect(status).toBe(503);
  });

  it("returns 400 when no prompt is available", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });
    const { status } = await jsonRequest(app, "POST", "/api/lookup/k/assess");
    expect(status).toBe(400);
  });

  it("runs a fresh assessment with an explicit prompt", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient(
      '{"value":"v","confidence":0.7,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { status, body } = await jsonRequest(app, "POST", "/api/lookup/k/assess", {
      prompt: "What is x?",
    });
    expect(status).toBe(201);
    expect(body.assessment.value).toBe("v");
    expect(body.assessment.confidence).toBe(0.7);
    expect(complete.calls[0]!.userPrompt).toBe("What is x?");
  });

  it("reuses the stored prompt when none is provided", async () => {
    const store = createMemoryKeyStore();
    await store.recordPrompt("k", "stored", "h1");
    const complete = createFakeCompleteClient(
      '{"value":"v","confidence":0.7,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    await jsonRequest(app, "POST", "/api/lookup/k/assess");
    expect(complete.calls[0]!.userPrompt).toBe("stored");
  });

  it("returns 502 when the assess pipeline fails", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient();
    complete.enqueueError("upstream gone");
    const assessor = createAssessor({ store, complete });
    const app = buildApp(store, { assessor });

    const { status, body } = await jsonRequest(app, "POST", "/api/lookup/k/assess", {
      prompt: "p",
    });
    expect(status).toBe(502);
    expect(body.error).toBe("upstream gone");
  });
});
