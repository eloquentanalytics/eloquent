/**
 * Unit tests for `applyCriteria` — the pure filter→rank→diversify→cap pipeline
 * that backs `selectModelsForPreset`/`getPreset`. No I/O, no mocking required:
 * we feed a synthetic `ModelInfo[]` registry directly into the function.
 *
 * Coverage:
 *   - Filter: usecase, maxBlendedCostPerMillion, maxLatencyMs (lenient), tagQuery
 *   - Rank: intelligence_desc, cost_asc, latency_asc, context_desc
 *   - Diversify: diverseArchitectures keeps one model per architecture_group_id
 *   - Cap: targetSize hard-limits the roster
 */

import { describe, it, expect } from "vitest";
import { applyCriteria } from "../../../src/lib/dial/presets.js";
import type { ModelInfo } from "../../../src/lib/model-registry.js";

// ── Synthetic registry builder ────────────────────────────────────────────────

/**
 * Build a minimal valid ModelInfo. Required string fields are filled with
 * placeholder values so TypeScript is satisfied; only the overrides matter
 * for the test assertions.
 */
function mkModel(overrides: Partial<ModelInfo> & { id: string }): ModelInfo {
  return {
    managed_by: "eloquent_registry",
    model_alias_id: overrides.id,
    snapshot_model_id: overrides.id,
    access_technology_id: "direct",
    serving_provider_id: "test-provider",
    publisher_id: "test-publisher",
    model_family_id: "test-family",
    capability_profile_id: "base",
    schema_setting_name: "x",
    canonical_snapshot_name: overrides.id, // used by deduplicateModels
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

// ── Synthetic registry ────────────────────────────────────────────────────────
//
// blendedPricePerMillion = (3 * input_per_tok + output_per_tok) / 4 * 1_000_000
//
// Model blended costs ($/M):
//   alpha:   input=1e-6,  output=4e-6   → (3+4)/4     = 1.75
//   beta:    input=5e-7,  output=2e-6   → (1.5+2)/4   = 0.875
//   gamma:   input=2e-6,  output=8e-6   → (6+8)/4     = 3.5
//   delta:   input=1e-7,  output=4e-7   → (0.3+0.4)/4 ≈ 0.175
//   epsilon: input=3e-6,  output=1.2e-5 → (9+12)/4    = 5.25
//   zeta:    input=5e-7,  output=2e-6   → 0.875  (same cost as beta, different arch/usecase)
//   eta:     no cost fields              → blended = 0

const REGISTRY: ModelInfo[] = [
  mkModel({
    id: "alpha",
    primary_usecase_id: "generalist",
    quality_tier_id: "efficient",
    license_id: "proprietary",
    input_cost_per_token: 1e-6,
    output_cost_per_token: 4e-6,
    median_latency_ms: 2000,
    reference_intelligence_score: 70,
    max_input_tokens: 64_000,
    architecture_group_id: "ADG-A",
    tags: "modality.text usecase.generalist",
  }),
  mkModel({
    id: "beta",
    primary_usecase_id: "generalist",
    quality_tier_id: "frontier",
    license_id: "open_weight",
    input_cost_per_token: 5e-7,
    output_cost_per_token: 2e-6,
    median_latency_ms: 800,
    reference_intelligence_score: 85,
    max_input_tokens: 128_000,
    architecture_group_id: "ADG-B",
    tags: "modality.text usecase.generalist modality.multimodal",
  }),
  mkModel({
    id: "gamma",
    primary_usecase_id: "code",
    quality_tier_id: "frontier",
    license_id: "proprietary",
    input_cost_per_token: 2e-6,
    output_cost_per_token: 8e-6,
    median_latency_ms: 1500,
    reference_intelligence_score: 92,
    max_input_tokens: 256_000,
    architecture_group_id: "ADG-C",
    tags: "modality.text usecase.code",
  }),
  mkModel({
    id: "delta",
    primary_usecase_id: "generalist",
    quality_tier_id: "efficient",
    license_id: "open_weight",
    input_cost_per_token: 1e-7,
    output_cost_per_token: 4e-7,
    median_latency_ms: 500,
    reference_intelligence_score: 60,
    max_input_tokens: 32_000,
    architecture_group_id: "ADG-A", // same arch group as alpha
    tags: "modality.text usecase.generalist",
  }),
  mkModel({
    id: "epsilon",
    primary_usecase_id: "generalist",
    quality_tier_id: "frontier",
    license_id: "proprietary",
    input_cost_per_token: 3e-6,
    output_cost_per_token: 1.2e-5,
    median_latency_ms: 4000,
    reference_intelligence_score: 78,
    max_input_tokens: 200_000,
    architecture_group_id: "ADG-D",
    tags: "modality.text usecase.generalist modality.multimodal",
  }),
  mkModel({
    id: "zeta",
    primary_usecase_id: "domain",
    quality_tier_id: "efficient",
    license_id: "proprietary",
    input_cost_per_token: 5e-7,
    output_cost_per_token: 2e-6,
    // median_latency_ms deliberately absent — unmeasured latency
    reference_intelligence_score: 65,
    max_input_tokens: 64_000,
    architecture_group_id: "ADG-E",
    tags: "modality.text usecase.domain modality.multimodal",
  }),
  mkModel({
    id: "eta",
    primary_usecase_id: "generalist",
    quality_tier_id: "standard",
    license_id: "open_weight",
    // no cost fields → blended = 0
    median_latency_ms: 300,
    reference_intelligence_score: 50,
    max_input_tokens: 16_000,
    architecture_group_id: "ADG-F",
    tags: "modality.text usecase.generalist",
  }),
];

// ── Filter tests ──────────────────────────────────────────────────────────────

describe("applyCriteria — filter", () => {
  it("usecase (scalar) keeps only models whose primary_usecase_id matches", () => {
    const out = applyCriteria(REGISTRY, { usecase: "code", targetSize: 100 });
    expect(out.map((m) => m.id)).toEqual(["gamma"]);
  });

  it("usecase (array) keeps models matching any listed usecase", () => {
    const out = applyCriteria(REGISTRY, {
      usecase: ["generalist", "code"],
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    // domain (zeta) excluded; all others included
    expect(ids).not.toContain("zeta");
    expect(ids).toContain("gamma"); // code
    expect(ids).toContain("alpha"); // generalist
  });

  it("maxBlendedCostPerMillion filters by 3:1 blended cost", () => {
    // blended costs: eta≈0, delta≈0.175, beta=0.875, zeta=0.875, alpha=1.75 ...
    // cap at 1.0 → should include eta, delta, beta, zeta; exclude alpha, gamma, epsilon
    const out = applyCriteria(REGISTRY, {
      maxBlendedCostPerMillion: 1.0,
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toContain("eta");
    expect(ids).toContain("delta");
    expect(ids).toContain("beta");
    expect(ids).toContain("zeta");
    expect(ids).not.toContain("alpha"); // 1.75 > 1.0
    expect(ids).not.toContain("gamma"); // 3.5 > 1.0
    expect(ids).not.toContain("epsilon"); // 5.25 > 1.0
  });

  it("maxLatencyMs is lenient — model with no latency measurement passes through", () => {
    // cap at 1000ms: zeta has no latency (passes through), delta=500 (passes),
    // alpha=2000, gamma=1500, epsilon=4000 are measured-over-cap (excluded),
    // beta=800 and eta=300 are measured-under-cap (pass)
    const out = applyCriteria(REGISTRY, {
      maxLatencyMs: 1000,
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toContain("zeta"); // unmeasured — passes through
    expect(ids).toContain("delta"); // 500ms
    expect(ids).toContain("beta"); // 800ms
    expect(ids).toContain("eta"); // 300ms
    expect(ids).not.toContain("alpha"); // 2000ms exceeds cap
    expect(ids).not.toContain("gamma"); // 1500ms exceeds cap
    expect(ids).not.toContain("epsilon"); // 4000ms exceeds cap
  });

  it("tagQuery (required) keeps only models that have ALL required tags", () => {
    // only beta, epsilon, zeta carry the modality.multimodal tag
    const out = applyCriteria(REGISTRY, {
      tagQuery: { required: ["modality.multimodal"] },
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toEqual(["beta", "epsilon", "zeta"]);
  });

  it("tagQuery (anyOf) keeps models that have AT LEAST ONE listed tag", () => {
    // usecase.code appears only on gamma; usecase.domain appears only on zeta
    const out = applyCriteria(REGISTRY, {
      tagQuery: { anyOf: ["usecase.code", "usecase.domain"] },
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toEqual(["gamma", "zeta"]);
  });

  it("tagQuery (required + anyOf) applies both conditions as AND", () => {
    // required: modality.multimodal → {beta, epsilon, zeta}
    // anyOf: usecase.generalist|usecase.domain → {alpha, beta, delta, epsilon, eta, zeta}
    // intersection: beta, epsilon, zeta
    const out = applyCriteria(REGISTRY, {
      tagQuery: {
        required: ["modality.multimodal"],
        anyOf: ["usecase.generalist", "usecase.domain"],
      },
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toEqual(["beta", "epsilon", "zeta"]);
  });

  it("combining filters narrows results (usecase AND qualityTier)", () => {
    // generalist (alpha, beta, delta, epsilon, eta) AND frontier (beta, gamma, epsilon)
    // intersection: beta, epsilon
    const out = applyCriteria(REGISTRY, {
      usecase: "generalist",
      qualityTier: "frontier",
      targetSize: 100,
    });
    const ids = out.map((m) => m.id).sort();
    expect(ids).toEqual(["beta", "epsilon"]);
  });
});

// ── Rank tests ────────────────────────────────────────────────────────────────

describe("applyCriteria — rank", () => {
  it("intelligence_desc orders by reference_intelligence_score descending", () => {
    // scores: gamma=92, beta=85, epsilon=78, alpha=70, zeta=65, delta=60, eta=50
    const out = applyCriteria(REGISTRY, {
      rank: "intelligence_desc",
      targetSize: 100,
    });
    const scores = out.map((m) => m.reference_intelligence_score);
    for (let i = 0; i < scores.length - 1; i++) {
      const curr = scores[i] ?? -1;
      const next = scores[i + 1] ?? -1;
      expect(curr).toBeGreaterThanOrEqual(next);
    }
    // top-2 by intelligence
    expect(out[0].id).toBe("gamma");
    expect(out[1].id).toBe("beta");
  });

  it("cost_asc orders by blended cost ascending", () => {
    // blended: eta=0, delta≈0.175, beta=0.875, zeta=0.875, alpha=1.75, gamma=3.5, epsilon=5.25
    const out = applyCriteria(REGISTRY, {
      rank: "cost_asc",
      targetSize: 100,
    });
    // cheapest first
    expect(out[0].id).toBe("eta"); // blended = 0
    expect(out[1].id).toBe("delta"); // blended ≈ 0.175
    // most expensive last
    expect(out[out.length - 1].id).toBe("epsilon"); // blended = 5.25
  });

  it("latency_asc orders measured latency ascending, unmeasured models sort last", () => {
    // measured latencies: eta=300, delta=500, beta=800, gamma=1500, alpha=2000, epsilon=4000
    // zeta has no latency → sorts to end (Infinity)
    const out = applyCriteria(REGISTRY, {
      rank: "latency_asc",
      targetSize: 100,
    });
    expect(out[0].id).toBe("eta"); // 300ms
    expect(out[1].id).toBe("delta"); // 500ms
    expect(out[out.length - 1].id).toBe("zeta"); // unmeasured → Infinity
  });

  it("context_desc orders by max_input_tokens descending", () => {
    // context sizes: gamma=256k, epsilon=200k, beta=128k, alpha=64k, zeta=64k, delta=32k, eta=16k
    const out = applyCriteria(REGISTRY, {
      rank: "context_desc",
      targetSize: 100,
    });
    expect(out[0].id).toBe("gamma"); // 256k
    expect(out[1].id).toBe("epsilon"); // 200k
    expect(out[out.length - 1].id).toBe("eta"); // 16k
  });
});

// ── Diversify tests ───────────────────────────────────────────────────────────

describe("applyCriteria — diverseArchitectures", () => {
  it("keeps exactly one model per architecture_group_id", () => {
    const out = applyCriteria(REGISTRY, {
      diverseArchitectures: true,
      targetSize: 100,
    });
    const groups = out.map((m) => m.architecture_group_id);
    expect(new Set(groups).size).toBe(groups.length);
  });

  it("when combined with intelligence_desc rank, picks the smarter model from each group", () => {
    // alpha(score=70) and delta(score=60) share ADG-A.
    // With intelligence_desc rank, alpha comes first → alpha is kept, delta dropped.
    const out = applyCriteria(REGISTRY, {
      rank: "intelligence_desc",
      diverseArchitectures: true,
      targetSize: 100,
    });
    const ids = out.map((m) => m.id);
    expect(ids).toContain("alpha");
    expect(ids).not.toContain("delta"); // same ADG-A, lower score
  });

  it("when combined with cost_asc rank, picks the cheaper representative from each group", () => {
    // ADG-A: alpha(1.75 $/M) vs delta(0.175 $/M) — delta is cheaper and appears first
    const out = applyCriteria(REGISTRY, {
      rank: "cost_asc",
      diverseArchitectures: true,
      targetSize: 100,
    });
    const ids = out.map((m) => m.id);
    expect(ids).toContain("delta"); // cheaper ADG-A representative
    expect(ids).not.toContain("alpha"); // same group, more expensive
  });
});

// ── Cap tests ─────────────────────────────────────────────────────────────────

describe("applyCriteria — targetSize cap", () => {
  it("limits output to exactly targetSize models when more pass all filters", () => {
    const out = applyCriteria(REGISTRY, { targetSize: 3 });
    expect(out).toHaveLength(3);
  });

  it("cap is applied after rank — returns the top-N ranked models", () => {
    // intelligence_desc: gamma(92), beta(85), epsilon(78), alpha(70), ...
    const out = applyCriteria(REGISTRY, {
      rank: "intelligence_desc",
      targetSize: 2,
    });
    expect(out).toHaveLength(2);
    expect(out[0].id).toBe("gamma");
    expect(out[1].id).toBe("beta");
  });

  it("when fewer models match than targetSize, returns all matching models", () => {
    const out = applyCriteria(REGISTRY, {
      usecase: "code",
      targetSize: 50,
    });
    // only gamma qualifies
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("gamma");
  });
});

// ── Combined pipeline tests ───────────────────────────────────────────────────

describe("applyCriteria — combined pipeline (filter→rank→diversify→cap)", () => {
  it("produces the expected final roster when all four stages apply", () => {
    // Filter: generalist usecase, cost ≤ 2.0/M
    //   candidates after usecase filter: alpha, beta, delta, epsilon, eta
    //   alpha=1.75 ✓, beta=0.875 ✓, delta=0.175 ✓, epsilon=5.25 ✗, eta=0 ✓
    //   survivors: alpha, beta, delta, eta
    // Rank: intelligence_desc → beta(85), alpha(70), delta(60), eta(50)
    // Diversify: ADG-B→beta, ADG-A→alpha (first seen), ADG-A→delta (dropped), ADG-F→eta
    //   result: [beta, alpha, eta]
    // Cap: 2 → [beta, alpha]
    const out = applyCriteria(REGISTRY, {
      usecase: "generalist",
      maxBlendedCostPerMillion: 2.0,
      rank: "intelligence_desc",
      diverseArchitectures: true,
      targetSize: 2,
    });
    expect(out).toHaveLength(2);
    expect(out[0].id).toBe("beta");
    expect(out[1].id).toBe("alpha");
  });

  it("empty registry always returns empty array", () => {
    const out = applyCriteria([], {
      usecase: "generalist",
      rank: "intelligence_desc",
      diverseArchitectures: true,
      targetSize: 10,
    });
    expect(out).toHaveLength(0);
  });

  it("criteria with no matching models returns empty array", () => {
    // frontier generalists cheaper than $0.10/M — nothing in our registry qualifies
    const out = applyCriteria(REGISTRY, {
      usecase: "generalist",
      qualityTier: "frontier",
      maxBlendedCostPerMillion: 0.1,
      targetSize: 10,
    });
    expect(out).toHaveLength(0);
  });
});
