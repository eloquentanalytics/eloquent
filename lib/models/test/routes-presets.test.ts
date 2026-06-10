/**
 * routes-presets.test.ts — HTTP coverage for SPEC §9.5–§9.6 (preset routes).
 *
 * Tests the preset query surface:
 *   GET /api/presets         (list)     SPEC §9.5
 *   GET /api/presets/:name   (resolve)  SPEC §9.6
 *
 * All mocks at the lib boundary — no real DB, no real network.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  fetchApp,
  bearerHeaders,
  makeFakeDb,
  makeSnapshot,
  VALID_BEARER,
  BAD_BEARER,
  MASTER_KEY,
  createTestAuthMiddleware,
  type FakeDb,
  type Snapshot,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Inline preset groups (subset for testing — mirrors SPEC §6.2)
// ---------------------------------------------------------------------------

interface PresetCriteria {
  usecase?: string | string[];
  qualityTier?: string;
  license?: string;
  modality?: string;
  maxBlendedCostPerMillion?: number;
  maxLatencyMs?: number;
  minContextTokens?: number;
  tagQuery?: { required?: string[]; anyOf?: string[] };
  rank?: string;
  diverseArchitectures?: boolean;
  targetSize: number;
}

const PRESET_GROUPS: Record<string, { description: string; criteria: PresetCriteria }> = {
  fast: {
    description: "Low latency, efficient tier preferred",
    criteria: {
      qualityTier: "efficient",
      rank: "latency_asc",
      targetSize: 20,
    },
  },
  strong: {
    description: "Frontier generalists, ranked by intelligence",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 40,
    },
  },
  budget: {
    description: "Cheapest models",
    criteria: {
      maxBlendedCostPerMillion: 1.0,
      rank: "cost_asc",
      targetSize: 20,
    },
  },
  open_weight: {
    description: "Open-weight license",
    criteria: {
      license: "open_weight",
      rank: "intelligence_desc",
      targetSize: 30,
    },
  },
};

// ---------------------------------------------------------------------------
// Simple filter pipeline (mirrors SPEC §6.3)
// ---------------------------------------------------------------------------

function blendedPricePerMillion(m: Snapshot): number {
  if (m.input_cost_per_token == null || m.output_cost_per_token == null) return Infinity;
  return ((3 * m.input_cost_per_token + m.output_cost_per_token) / 4) * 1_000_000;
}

function applyCriteria(models: Snapshot[], criteria: PresetCriteria): Snapshot[] {
  let filtered = [...models];

  if (criteria.usecase) {
    const usecases = Array.isArray(criteria.usecase) ? criteria.usecase : [criteria.usecase];
    filtered = filtered.filter((m) => usecases.includes(m.primary_usecase_id));
  }
  if (criteria.qualityTier) {
    filtered = filtered.filter((m) => m.quality_tier_id === criteria.qualityTier);
  }
  if (criteria.license) {
    filtered = filtered.filter((m) => m.license_id === criteria.license);
  }
  if (criteria.modality) {
    filtered = filtered.filter((m) => m.primary_modality_id === criteria.modality);
  }
  if (criteria.maxBlendedCostPerMillion != null) {
    filtered = filtered.filter(
      (m) => blendedPricePerMillion(m) <= criteria.maxBlendedCostPerMillion!,
    );
  }
  if (criteria.maxLatencyMs != null) {
    filtered = filtered.filter(
      (m) => m.median_latency_ms == null || m.median_latency_ms <= criteria.maxLatencyMs!,
    );
  }
  if (criteria.minContextTokens != null) {
    filtered = filtered.filter(
      (m) => m.context_window_tokens != null && m.context_window_tokens >= criteria.minContextTokens!,
    );
  }

  return filtered.slice(0, criteria.targetSize);
}

// ---------------------------------------------------------------------------
// Test app with preset routes
// ---------------------------------------------------------------------------

function createPresetsApp(db: FakeDb, allModels: Snapshot[]): Hono {
  const app = new Hono();

  app.use("/api/*", createTestAuthMiddleware(MASTER_KEY));

  // GET /api/presets (SPEC §9.5)
  app.get("/api/presets", async (c) => {
    const groups: Record<string, { description: string; model_count: number }> = {};
    for (const [name, group] of Object.entries(PRESET_GROUPS)) {
      const matched = applyCriteria(allModels, group.criteria);
      groups[name] = {
        description: group.description,
        model_count: matched.length,
      };
    }

    // Discover tags
    const tagCategories: Record<string, string[]> = {};
    for (const m of allModels) {
      if (!m.tags) continue;
      for (const tag of m.tags.split(" ")) {
        const dotIdx = tag.indexOf(".");
        if (dotIdx === -1) continue;
        const category = tag.slice(0, dotIdx);
        const value = tag.slice(dotIdx + 1);
        if (!tagCategories[category]) tagCategories[category] = [];
        if (!tagCategories[category].includes(value)) {
          tagCategories[category].push(value);
        }
      }
    }

    return c.json({ groups, tag_categories: tagCategories });
  });

  // GET /api/presets/:name (SPEC §9.6)
  app.get("/api/presets/:name", async (c) => {
    const name = c.req.param("name");
    const group = PRESET_GROUPS[name];
    if (!group) {
      return c.json({ error: `Unknown preset: ${name}` }, 400);
    }

    const matched = applyCriteria(allModels, group.criteria);
    return c.json({
      preset: name,
      description: group.description,
      criteria: group.criteria,
      model_count: matched.length,
      models: matched.map((m) => ({
        id: m.id,
        alias: m.canonical_snapshot_name,
        publisher: m.publisher_id,
        tags: m.tags,
      })),
    });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/presets (SPEC §9.5)", () => {
  let db: FakeDb;
  let app: Hono;

  const models = [
    makeSnapshot(),
    makeSnapshot({
      id: "claude-sonnet-4-20250514",
      publisher_id: "anthropic",
      quality_tier_id: "frontier",
      primary_usecase_id: "generalist",
      input_cost_per_token: 0.000003,
      output_cost_per_token: 0.000015,
      tags: "usecase.generalist quality.frontier",
    }),
    makeSnapshot({
      id: "deepseek-v3",
      publisher_id: "deepseek",
      quality_tier_id: "efficient",
      primary_usecase_id: "code",
      input_cost_per_token: 0.00000027,
      output_cost_per_token: 0.0000011,
      median_latency_ms: 200,
      tags: "usecase.code quality.efficient license.open_weight",
      license_id: "open_weight",
    }),
    makeSnapshot({
      id: "gemma-3n",
      publisher_id: "google",
      quality_tier_id: "efficient",
      primary_usecase_id: "generalist",
      input_cost_per_token: 0.00000001,
      output_cost_per_token: 0.00000004,
      median_latency_ms: 100,
      tags: "usecase.generalist quality.efficient license.open_weight pricing.free",
      license_id: "open_weight",
    }),
  ];

  beforeEach(() => {
    db = makeFakeDb();
    app = createPresetsApp(db, models);
  });

  it("returns 401 without auth", async () => {
    const res = await fetchApp(app, "/api/presets");
    expect(res.status).toBe(401);
  });

  it("returns all preset groups with model counts", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.groups).toBeDefined();
    expect(body.groups.fast).toBeDefined();
    expect(body.groups.strong).toBeDefined();
    expect(body.groups.budget).toBeDefined();
    expect(body.groups.open_weight).toBeDefined();

    // Each group has description and model_count
    for (const [, group] of Object.entries(body.groups) as [string, any][]) {
      expect(group.description).toBeTypeOf("string");
      expect(group.model_count).toBeTypeOf("number");
    }
  });

  it("returns tag categories", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    const body = await res.json();

    expect(body.tag_categories).toBeDefined();
    expect(body.tag_categories.usecase).toContain("generalist");
    expect(body.tag_categories.quality).toContain("frontier");
  });

  it("fast preset selects efficient models", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    const body = await res.json();

    // DeepSeek and Gemma are efficient; GPT-4o and Claude are frontier
    expect(body.groups.fast.model_count).toBe(2);
  });

  it("strong preset selects frontier generalist/code models", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    const body = await res.json();

    // GPT-4o and Claude are frontier generalist
    expect(body.groups.strong.model_count).toBe(2);
  });

  it("open_weight preset selects open-weight models", async () => {
    const res = await fetchApp(app, "/api/presets", {
      headers: bearerHeaders(),
    });
    const body = await res.json();

    expect(body.groups.open_weight.model_count).toBe(2);
  });
});

describe("GET /api/presets/:name (SPEC §9.6)", () => {
  let db: FakeDb;
  let app: Hono;

  const models = [
    makeSnapshot(),
    makeSnapshot({
      id: "deepseek-v3",
      publisher_id: "deepseek",
      quality_tier_id: "efficient",
      primary_usecase_id: "code",
      input_cost_per_token: 0.00000027,
      output_cost_per_token: 0.0000011,
      tags: "usecase.code quality.efficient license.open_weight",
      license_id: "open_weight",
    }),
  ];

  beforeEach(() => {
    db = makeFakeDb();
    app = createPresetsApp(db, models);
  });

  it("resolves a named preset to models", async () => {
    const res = await fetchApp(app, "/api/presets/strong", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.preset).toBe("strong");
    expect(body.description).toBeTypeOf("string");
    expect(body.criteria).toBeDefined();
    expect(body.model_count).toBeTypeOf("number");
    expect(body.models).toBeInstanceOf(Array);
  });

  it("returns model list with expected fields", async () => {
    const res = await fetchApp(app, "/api/presets/open_weight", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.model_count).toBe(1); // only deepseek is open_weight
    expect(body.models[0]).toHaveProperty("id");
    expect(body.models[0]).toHaveProperty("publisher");
    expect(body.models[0]).toHaveProperty("tags");
  });

  it("returns 400 for unknown preset", async () => {
    const res = await fetchApp(app, "/api/presets/nonexistent", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(400);

    const body = await res.json();
    expect(body.error).toContain("Unknown preset");
  });
});
