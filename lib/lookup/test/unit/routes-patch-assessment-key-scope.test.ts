/**
 * PATCH /api/lookup/:key/assessments/:id — key-scoping regression test (D12)
 *
 * The old code extracted only `id` and called
 * store.flagAssessmentOutlier(id, isOutlier), ignoring the `:key` path param.
 * That meant PATCH /api/lookup/keyA/assessments/<id-belonging-to-keyB> would
 * silently flip keyB's assessment and return 200 — a cross-key mutation.
 *
 * These tests FAIL on the old code:
 * - The cross-key PATCH returns 200 on old code (should be 404).
 * - keyB's assessment is mutated on old code (is_outlier becomes true).
 *
 * After the fix, flagAssessmentOutlier(key, id, isOutlier) scopes the UPDATE
 * to WHERE id = $id AND key = $key, so a mismatched pair returns null → 404.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { createLookupRoutes } from "../../src/routes/lookup.js";
import type { KeyStore } from "../../src/lib/store.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { EQ_AUTH_KEY } from "eloquentsurfaces/auth";

const BASE = "http://localhost";

function buildApp(store: KeyStore): Hono {
  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    c.set(EQ_AUTH_KEY as "eqAuth", {
      specialistId: null,
      email: null,
      isOwner: true,
      isMaster: true,
      method: "master",
    });
    await next();
  });
  app.route("/", createLookupRoutes({ store }));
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

describe("PATCH /api/lookup/:key/assessments/:id — key scoping", () => {
  let store: KeyStore;
  let keyAAssessmentId: string;
  let keyBAssessmentId: string;

  beforeEach(async () => {
    store = createMemoryKeyStore();

    // Seed keyA with one assessment (is_outlier starts false)
    const asmA = await store.insertAssessment({
      key: "keyA",
      value: "10",
      confidence: 0.9,
      source: "manual",
    });
    keyAAssessmentId = asmA.id;

    // Seed keyB with one assessment (is_outlier starts false)
    const asmB = await store.insertAssessment({
      key: "keyB",
      value: "20",
      confidence: 0.8,
      source: "manual",
    });
    keyBAssessmentId = asmB.id;
  });

  it("returns 404 when key does not match the assessment's key (cross-key PATCH)", async () => {
    // The old code would find keyB's assessment by id regardless of the URL key,
    // flip is_outlier to true, and return 200. That is the bug.
    // After the fix, scoping by key means the row is not found → 404.
    const app = buildApp(store);
    const { status } = await jsonRequest(
      app,
      "PATCH",
      `/api/lookup/keyA/assessments/${keyBAssessmentId}`,
      { is_outlier: true },
    );
    expect(status).toBe(404);
  });

  it("does NOT mutate keyB's assessment when a cross-key PATCH is rejected", async () => {
    const app = buildApp(store);
    await jsonRequest(
      app,
      "PATCH",
      `/api/lookup/keyA/assessments/${keyBAssessmentId}`,
      { is_outlier: true },
    );
    // keyB's assessment must remain is_outlier: false
    const history = await store.listAssessments({ key: "keyB", limit: 10, offset: 0 });
    expect(history).toHaveLength(1);
    expect(history[0]!.isOutlier).toBe(false);
  });

  it("returns 200 and flips the outlier flag when key matches the assessment's key", async () => {
    const app = buildApp(store);
    const { status, body } = await jsonRequest(
      app,
      "PATCH",
      `/api/lookup/keyA/assessments/${keyAAssessmentId}`,
      { is_outlier: true },
    );
    expect(status).toBe(200);
    expect(body.assessment.is_outlier).toBe(true);
    expect(body.assessment.id).toBe(keyAAssessmentId);
  });

  it("returns 400 when is_outlier is missing from the body", async () => {
    const app = buildApp(store);
    const { status } = await jsonRequest(
      app,
      "PATCH",
      `/api/lookup/keyA/assessments/${keyAAssessmentId}`,
      { wrong_field: true },
    );
    expect(status).toBe(400);
  });

  it("returns 404 for a completely unknown assessment id", async () => {
    const app = buildApp(store);
    const { status } = await jsonRequest(
      app,
      "PATCH",
      "/api/lookup/keyA/assessments/00000000-0000-0000-0000-000000000000",
      { is_outlier: false },
    );
    expect(status).toBe(404);
  });
});
