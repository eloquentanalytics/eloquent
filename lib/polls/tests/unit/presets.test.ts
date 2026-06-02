import { describe, it, expect } from "vitest";
import {
  PRESET_GROUPS,
  DEFAULT_PRESET,
  DEFAULT_BATCH_SIZE,
  applyCriteria,
  parsePresetToQuery,
  parsePresetToCriteria,
  matchesQuery,
  resolvePollPreset,
  type PresetCriteria,
} from "../../src/lib/dial/presets.js";
import type { ModelInfo } from "../../src/lib/model-registry.js";

function model(overrides: Partial<ModelInfo>): ModelInfo {
  return {
    id: overrides.id ?? `test::test::test::${overrides.canonical_snapshot_name ?? "model"}`,
    managed_by: "eloquent_registry",
    model_alias_id: "alias",
    snapshot_model_id: "snapshot",
    access_technology_id: "test",
    serving_provider_id: "test",
    publisher_id: "test",
    model_family_id: "fam",
    capability_profile_id: "base",
    schema_setting_name: "x",
    canonical_snapshot_name: overrides.canonical_snapshot_name ?? "model",
    primary_usecase_id: "generalist",
    quality_tier_id: "efficient",
    primary_modality_id: "text",
    license_id: "proprietary",
    tags: "",
    tools_mode_id: "none",
    reasoning_mode_id: "none",
    search_mode_id: "none",
    supports_function_calling: false,
    supports_reasoning: false,
    supports_web_search: false,
    reference_score_status: "unmeasured",
    ...overrides,
  };
}

describe("Model presets", () => {
  describe("PRESET_GROUPS structure", () => {
    it("has a default preset defined in the groups", () => {
      expect(PRESET_GROUPS[DEFAULT_PRESET]).toBeDefined();
    });

    it("all named groups have description and criteria", () => {
      for (const [name, group] of Object.entries(PRESET_GROUPS)) {
        expect(group.description, `${name} missing description`).toBeTruthy();
        expect(group.criteria, `${name} missing criteria`).toBeDefined();
        expect(
          group.criteria.targetSize,
          `${name} missing targetSize`
        ).toBeGreaterThan(0);
      }
    });

    it("includes the documented public presets and legacy aliases", () => {
      const names = Object.keys(PRESET_GROUPS);
      expect(names).toContain("broad");
      expect(names).toContain("fast");
      expect(names).toContain("strong");
      expect(names).toContain("generalist");
      expect(names).toContain("frontier");
      expect(names).toContain("efficient");
      expect(names).toContain("frontier_generalist");
      expect(names).toContain("fast_and_cheap");
      expect(names).toContain("budget");
    });

    it("defaults new polls to fast_and_cheap", () => {
      expect(DEFAULT_PRESET).toBe("fast_and_cheap");
      expect(PRESET_GROUPS[DEFAULT_PRESET]).toBeDefined();
    });
  });

  describe("resolvePollPreset", () => {
    it("returns explicit preset when set", () => {
      expect(resolvePollPreset("generalist", undefined)).toBe("generalist");
      expect(resolvePollPreset("  efficient  ", "any hint")).toBe("efficient");
    });

    it("returns undefined when only model_selection_hint is set", () => {
      expect(resolvePollPreset(undefined, "prefer cheap models")).toBeUndefined();
      expect(resolvePollPreset("", "  hint  ")).toBeUndefined();
    });

    it("returns DEFAULT_PRESET when neither preset nor hint", () => {
      expect(resolvePollPreset(undefined, undefined)).toBe("fast_and_cheap");
      expect(resolvePollPreset("", undefined)).toBe("fast_and_cheap");
    });
  });

  describe("parsePresetToCriteria", () => {
    it("returns the named group's criteria for known presets", () => {
      const broad = parsePresetToCriteria("broad");
      expect(broad.usecase).toEqual(["generalist", "code"]);
      expect(broad.rank).toBe("intelligence_desc");

      const strong = parsePresetToCriteria("strong");
      expect(strong.usecase).toEqual(["generalist", "code"]);
      expect(strong.qualityTier).toBe("frontier");

      const fast = parsePresetToCriteria("fast");
      expect(fast.usecase).toEqual(["generalist", "code"]);
      expect(fast.maxBlendedCostPerMillion).toBe(1.0);
    });

    it("wraps raw tag strings as a tagQuery criteria", () => {
      const c = parsePresetToCriteria("quality.frontier usecase.code");
      expect(c.tagQuery).toEqual({
        required: ["quality.frontier", "usecase.code"],
      });
      expect(c.targetSize).toBeGreaterThan(0);
    });

    it("parses pipe-separated OR in raw queries", () => {
      const c = parsePresetToCriteria("pricing.budget|pricing.free");
      expect(c.tagQuery).toEqual({
        anyOf: ["pricing.budget", "pricing.free"],
      });
    });
  });

  describe("parsePresetToQuery (raw tag parser, no group lookup)", () => {
    it("parses space-separated tags as AND query", () => {
      expect(parsePresetToQuery("quality.frontier usecase.code")).toEqual({
        required: ["quality.frontier", "usecase.code"],
      });
    });

    it("parses pipe-separated tags as OR query", () => {
      expect(parsePresetToQuery("pricing.budget|pricing.free")).toEqual({
        anyOf: ["pricing.budget", "pricing.free"],
      });
    });

    it("parses mixed AND + OR", () => {
      expect(
        parsePresetToQuery("pricing.budget|pricing.free usecase.generalist")
      ).toEqual({
        anyOf: ["pricing.budget", "pricing.free"],
        required: ["usecase.generalist"],
      });
    });

    it("returns empty query for empty string", () => {
      const q = parsePresetToQuery("");
      expect(q.required ?? []).toHaveLength(0);
      expect(q.anyOf ?? []).toHaveLength(0);
    });
  });

  describe("matchesQuery", () => {
    it("matches when all required tags are present", () => {
      const tags = ["quality.frontier", "usecase.generalist", "modality.text"];
      expect(
        matchesQuery(tags, {
          required: ["quality.frontier", "usecase.generalist"],
        })
      ).toBe(true);
    });

    it("rejects when a required tag is missing", () => {
      const tags = ["quality.frontier", "modality.text"];
      expect(
        matchesQuery(tags, {
          required: ["quality.frontier", "usecase.generalist"],
        })
      ).toBe(false);
    });

    it("matches when any anyOf tag is present", () => {
      const tags = ["pricing.free", "usecase.generalist"];
      expect(
        matchesQuery(tags, { anyOf: ["pricing.budget", "pricing.free"] })
      ).toBe(true);
    });

    it("empty query matches everything", () => {
      expect(matchesQuery(["anything"], {})).toBe(true);
      expect(matchesQuery([], {})).toBe(true);
    });
  });

  describe("applyCriteria", () => {
    const models = [
      model({
        canonical_snapshot_name: "frontier-a",
        primary_usecase_id: "generalist",
        quality_tier_id: "frontier",
        input_cost_per_token: 3e-6,
        output_cost_per_token: 1.5e-5,
        median_latency_ms: 4000,
        reference_intelligence_score: 80,
        max_input_tokens: 200_000,
        architecture_group_id: "ADG-01",
      }),
      model({
        canonical_snapshot_name: "frontier-b",
        primary_usecase_id: "generalist",
        quality_tier_id: "frontier",
        input_cost_per_token: 5e-6,
        output_cost_per_token: 2e-5,
        median_latency_ms: 3000,
        reference_intelligence_score: 75,
        max_input_tokens: 128_000,
        architecture_group_id: "ADG-01",
      }),
      model({
        canonical_snapshot_name: "budget-fast",
        primary_usecase_id: "generalist",
        quality_tier_id: "efficient",
        input_cost_per_token: 1e-7,
        output_cost_per_token: 4e-7,
        median_latency_ms: 800,
        reference_intelligence_score: 55,
        max_input_tokens: 32_000,
        architecture_group_id: "ADG-04",
      }),
      model({
        canonical_snapshot_name: "code-only",
        primary_usecase_id: "code",
        quality_tier_id: "frontier",
        input_cost_per_token: 2e-6,
        output_cost_per_token: 8e-6,
        median_latency_ms: 2000,
        reference_intelligence_score: 90,
        max_input_tokens: 256_000,
        architecture_group_id: "ADG-08",
      }),
      model({
        canonical_snapshot_name: "unmeasured",
        primary_usecase_id: "generalist",
        quality_tier_id: "efficient",
        input_cost_per_token: 5e-7,
        output_cost_per_token: 2e-6,
        reference_intelligence_score: 60,
        max_input_tokens: 64_000,
        architecture_group_id: "ADG-04",
      }),
    ];

    it("filters by usecase enum (not tag)", () => {
      const out = applyCriteria(models, { usecase: "code", targetSize: 10 });
      expect(out.map((m) => m.canonical_snapshot_name)).toEqual(["code-only"]);
    });

    it("filters by usecase array (e.g. generalist + code)", () => {
      const out = applyCriteria(models, {
        usecase: ["generalist", "code"],
        targetSize: 10,
      });
      expect(out.map((m) => m.canonical_snapshot_name).sort()).toEqual([
        "budget-fast",
        "code-only",
        "frontier-a",
        "frontier-b",
        "unmeasured",
      ]);
    });

    it("filters by qualityTier enum", () => {
      const out = applyCriteria(models, {
        qualityTier: "frontier",
        targetSize: 10,
      });
      expect(out.map((m) => m.canonical_snapshot_name).sort()).toEqual([
        "code-only",
        "frontier-a",
        "frontier-b",
      ]);
    });

    it("filters by max blended cost (3:1 ratio)", () => {
      const out = applyCriteria(models, {
        maxBlendedCostPerMillion: 1.0,
        targetSize: 10,
      });
      const names = out.map((m) => m.canonical_snapshot_name).sort();
      expect(names).toEqual(["budget-fast", "unmeasured"]);
    });

    it("maxLatencyMs is lenient — unmeasured models pass through", () => {
      const out = applyCriteria(models, {
        maxLatencyMs: 1000,
        targetSize: 10,
      });
      const names = out.map((m) => m.canonical_snapshot_name).sort();
      expect(names).toEqual(["budget-fast", "unmeasured"]);
    });

    it("ranks by intelligence_desc", () => {
      const out = applyCriteria(models, {
        rank: "intelligence_desc",
        targetSize: 10,
      });
      expect(out.map((m) => m.canonical_snapshot_name)).toEqual([
        "code-only",
        "frontier-a",
        "frontier-b",
        "unmeasured",
        "budget-fast",
      ]);
    });

    it("ranks by cost_asc using blended price", () => {
      const out = applyCriteria(models, {
        rank: "cost_asc",
        targetSize: 10,
      });
      expect(out[0].canonical_snapshot_name).toBe("budget-fast");
      expect(out[out.length - 1].canonical_snapshot_name).toBe("frontier-b");
    });

    it("diverseArchitectures keeps one model per architecture group", () => {
      const out = applyCriteria(models, {
        rank: "intelligence_desc",
        diverseArchitectures: true,
        targetSize: 10,
      });
      const groups = out.map((m) => m.architecture_group_id);
      expect(new Set(groups).size).toBe(groups.length);
      expect(out.map((m) => m.canonical_snapshot_name)).toEqual([
        "code-only",
        "frontier-a",
        "unmeasured",
      ]);
    });

    it("targetSize caps the roster", () => {
      const out = applyCriteria(models, {
        rank: "intelligence_desc",
        targetSize: 2,
      });
      expect(out).toHaveLength(2);
    });

    it("strong preset: frontier generalists+code ranked by intelligence", () => {
      const criteria: PresetCriteria = PRESET_GROUPS.strong.criteria;
      const out = applyCriteria(models, criteria);
      expect(out.map((m) => m.canonical_snapshot_name)).toEqual([
        "code-only",
        "frontier-a",
        "frontier-b",
      ]);
    });

    it("fast preset: cheap generalists ranked by latency", () => {
      const out = applyCriteria(models, PRESET_GROUPS.fast.criteria);
      expect(out[0].canonical_snapshot_name).toBe("budget-fast");
    });
  });

  it("DEFAULT_BATCH_SIZE is defined and reasonable", () => {
    expect(DEFAULT_BATCH_SIZE).toBe(10);
  });
});
