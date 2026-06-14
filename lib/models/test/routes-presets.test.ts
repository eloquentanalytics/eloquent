/**
 * routes-presets.test.ts — HTTP coverage for SPEC §9.5–§9.6 (preset routes).
 *
 * Tests the preset query surface against the REAL createPresetRoutes handler:
 *   GET /api/presets         (list)     SPEC §9.5
 *   GET /api/presets/:name   (resolve)  SPEC §9.6
 *
 * Owner decision (2026-06-14):
 *   - Unknown bare-word preset name → 422 (invalid preset, fail loud)
 *   - Ad-hoc tag queries require explicit category.tag syntax (dotted) → 200
 *   - Bare unknown word that is neither a known preset nor a dotted token → 422
 *
 * All mocks at the lib boundary — no real DB, no real network.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import type postgres from "postgres";
import { createPresetRoutes } from "../src/routes/presets.js";
import {
  fetchApp,
  bearerHeaders,
  makeSnapshot,
  MASTER_KEY,
  createTestAuthMiddleware,
  type Snapshot,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Minimal tagged-template fake db for preset route tests
//
// createPresetRoutes uses db as a tagged template directly:
//   db`SELECT * FROM snapshots WHERE ...`
// We create a callable function with a promise-returning tagged template
// signature, seeded with the rows to return.
// ---------------------------------------------------------------------------

function makePresetFakeDb(rows: Snapshot[]): postgres.Sql {
  // postgres.Sql is called as a tagged template: db`...` returns a promise
  // that resolves to an array. We implement the bare minimum here.
  const fn = (_strings: TemplateStringsArray, ..._values: unknown[]): any => {
    return Promise.resolve(rows);
  };
  return fn as unknown as postgres.Sql;
}

// ---------------------------------------------------------------------------
// Shared model fixture
// ---------------------------------------------------------------------------

const TEST_MODELS: Snapshot[] = [
  makeSnapshot(), // GPT-4o: frontier, generalist, vision_input, proprietary
  makeSnapshot({
    id: "claude-sonnet-4-20250514",
    canonical_snapshot_name: "claude-sonnet-4-20250514",
    publisher_id: "anthropic",
    quality_tier_id: "frontier",
    primary_usecase_id: "generalist",
    primary_modality_id: "text",
    license_id: "proprietary",
    input_cost_per_token: 0.000003,
    output_cost_per_token: 0.000015,
    median_latency_ms: 600,
    reference_intelligence_score: 52,
    tags: "usecase.generalist quality.frontier",
  }),
  makeSnapshot({
    id: "deepseek-v3",
    canonical_snapshot_name: "deepseek-v3",
    publisher_id: "deepseek",
    quality_tier_id: "efficient",
    primary_usecase_id: "code",
    primary_modality_id: "text",
    license_id: "open_weight",
    input_cost_per_token: 0.00000027,
    output_cost_per_token: 0.0000011,
    median_latency_ms: 200,
    reference_intelligence_score: 38,
    tags: "usecase.code quality.efficient license.open_weight",
  }),
  makeSnapshot({
    id: "gemma-3n",
    canonical_snapshot_name: "gemma-3n",
    publisher_id: "google",
    quality_tier_id: "efficient",
    primary_usecase_id: "generalist",
    primary_modality_id: "text",
    license_id: "open_weight",
    input_cost_per_token: 0.00000001,
    output_cost_per_token: 0.00000004,
    median_latency_ms: 100,
    reference_intelligence_score: 30,
    tags: "usecase.generalist quality.efficient license.open_weight pricing.free",
  }),
];

// ---------------------------------------------------------------------------
// Test app using the REAL createPresetRoutes
// ---------------------------------------------------------------------------

function createPresetsTestApp(models: Snapshot[]): Hono {
  const db = makePresetFakeDb(models);
  const app = new Hono();
  app.use("/api/*", createTestAuthMiddleware(MASTER_KEY));
  app.route("/", createPresetRoutes({ db }));
  return app;
}

// ---------------------------------------------------------------------------
// GET /api/presets (SPEC §9.5)
// ---------------------------------------------------------------------------

describe("GET /api/presets (SPEC §9.5)", () => {
  let app: Hono;

  beforeEach(() => {
    app = createPresetsTestApp(TEST_MODELS);
  });

  it("returns 401 without auth", async () => {
    const res = await fetchApp(app, "/api/presets");
    expect(res.status).toBe(401);
  });

  it("returns all preset groups with description and model_count", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.groups).toBeDefined();

    // Spot-check a few named presets from SPEC §6.2
    expect(body.groups.fast).toBeDefined();
    expect(body.groups.strong).toBeDefined();
    expect(body.groups.budget).toBeDefined();
    expect(body.groups.open_weight).toBeDefined();

    for (const [, group] of Object.entries(body.groups) as [string, any][]) {
      expect(group.description).toBeTypeOf("string");
      expect(group.model_count).toBeTypeOf("number");
    }
  });

  it("returns tag_categories discovered from model tags", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    const body = await res.json();

    expect(body.tag_categories).toBeDefined();
    expect(body.tag_categories.usecase).toContain("generalist");
    expect(body.tag_categories.quality).toContain("frontier");
  });
});

// ---------------------------------------------------------------------------
// GET /api/presets/:name (SPEC §9.6)
// ---------------------------------------------------------------------------

describe("GET /api/presets/:name (SPEC §9.6)", () => {
  let app: Hono;

  beforeEach(() => {
    app = createPresetsTestApp(TEST_MODELS);
  });

  it("returns 401 without auth", async () => {
    const res = await fetchApp(app, "/api/presets/fast");
    expect(res.status).toBe(401);
  });

  // ---- known preset resolves 200 ----

  it("resolves a known named preset to models (200)", async () => {
    const res = await fetchApp(app, "/api/presets/fast", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.preset).toBe("fast");
    expect(body.description).toBeTypeOf("string");
    expect(body.criteria).toBeDefined();
    expect(body.model_count).toBeTypeOf("number");
    expect(body.models).toBeInstanceOf(Array);
    expect(body.models[0]).toHaveProperty("id");
    expect(body.models[0]).toHaveProperty("publisher");
    expect(body.models[0]).toHaveProperty("tags");
  });

  it("resolves 'strong' preset and returns frontier generalist models (200)", async () => {
    const res = await fetchApp(app, "/api/presets/strong", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.preset).toBe("strong");
    // GPT-4o and Claude are frontier generalist
    expect(body.model_count).toBe(2);
  });

  // ---- ad-hoc dotted category.tag query resolves 200 ----

  it("resolves an explicit dotted category.tag ad-hoc query (200)", async () => {
    // SPEC §9.6 / §5.3: dotted token is a valid ad-hoc tag query
    const res = await fetchApp(app, "/api/presets/quality.efficient", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.preset).toBe("quality.efficient");
    expect(body.models).toBeInstanceOf(Array);
    // deepseek-v3 and gemma-3n have quality.efficient tag
    expect(body.model_count).toBe(2);
  });

  it("resolves a multi-token dotted ad-hoc query separated by spaces (200)", async () => {
    // Space-separated tokens = AND logic per SPEC §6.4
    const res = await fetchApp(
      app,
      "/api/presets/" + encodeURIComponent("quality.efficient usecase.generalist"),
      { headers: bearerHeaders() },
    );
    expect(res.status).toBe(200);

    const body = await res.json();
    // Only gemma-3n has both quality.efficient AND usecase.generalist
    expect(body.model_count).toBe(1);
  });

  // ---- unknown bare-word → 422 (owner decision 2026-06-14) ----

  it("returns 422 for an unknown bare-word preset name", async () => {
    const res = await fetchApp(app, "/api/presets/nonexistnt", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.error).toBeDefined();
  });

  it("returns 422 for a typo preset name that looks valid but is not known", async () => {
    const res = await fetchApp(app, "/api/presets/fronteir", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.error).toBeDefined();
  });

  it("returns 422 for a bare word that is not dotted (no category.tag format)", async () => {
    // 'openweight' is not a known preset and not in category.tag form
    const res = await fetchApp(app, "/api/presets/openweight", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.error).toBeDefined();
  });
});
