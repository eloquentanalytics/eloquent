/**
 * filter-pipeline.test.ts — Unit tests for SPEC §6.1–§6.4 (filter pipeline).
 *
 * Tests the pure, deterministic filter pipeline:
 *   - Hard filters (usecase, quality tier, license, modality, cost, latency, context)
 *   - Tag query matching (AND/OR logic)
 *   - Deduplication by canonical_snapshot_name
 *   - Ranking (intelligence, cost, latency, context)
 *   - Architecture diversity
 *   - Target size capping
 *
 * No HTTP, no DB — these are pure function tests.
 */

import { describe, it, expect } from "vitest";
import { makeSnapshot, type Snapshot } from "./_setup.js";

// ---------------------------------------------------------------------------
// Inline implementations of the filter pipeline (SPEC §6.1–§6.4)
// These will be replaced by imports from src/ once implemented.
// ---------------------------------------------------------------------------

interface TagQuery {
  required?: string[];
  anyOf?: string[];
}

interface PresetCriteria {
  usecase?: string | string[];
  qualityTier?: string;
  license?: string;
  modality?: string;
  maxBlendedCostPerMillion?: number;
  maxLatencyMs?: number;
  minContextTokens?: number;
  tagQuery?: TagQuery;
  rank?: "intelligence_desc" | "cost_asc" | "latency_asc" | "context_desc";
  diverseArchitectures?: boolean;
  targetSize: number;
}

function blendedPricePerMillion(m: Snapshot): number {
  if (m.input_cost_per_token == null || m.output_cost_per_token == null) return Infinity;
  return ((3 * m.input_cost_per_token + m.output_cost_per_token) / 4) * 1_000_000;
}

function matchesTagQuery(modelTags: string[], query: TagQuery): boolean {
  if (query.required) {
    for (const req of query.required) {
      if (!modelTags.includes(req)) return false;
    }
  }
  if (query.anyOf && query.anyOf.length > 0) {
    if (!query.anyOf.some((tag) => modelTags.includes(tag))) return false;
  }
  return true;
}

function parsePresetToQuery(preset: string): TagQuery {
  const tokens = preset.trim().split(/\s+/);
  const required: string[] = [];
  const anyOf: string[] = [];

  for (const token of tokens) {
    if (token.includes("|")) {
      anyOf.push(...token.split("|"));
    } else {
      required.push(token);
    }
  }

  return {
    required: required.length > 0 ? required : undefined,
    anyOf: anyOf.length > 0 ? anyOf : undefined,
  };
}

function deduplicateModels(models: Snapshot[]): Snapshot[] {
  const groups = new Map<string, Snapshot[]>();
  for (const m of models) {
    const key = m.canonical_snapshot_name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }

  const result: Snapshot[] = [];
  for (const group of groups.values()) {
    // Keep cheapest by input cost, tie-break by output cost
    group.sort((a, b) => {
      const aCost = a.input_cost_per_token ?? Infinity;
      const bCost = b.input_cost_per_token ?? Infinity;
      if (aCost !== bCost) return aCost - bCost;
      return (a.output_cost_per_token ?? Infinity) - (b.output_cost_per_token ?? Infinity);
    });
    result.push(group[0]);
  }
  return result;
}

function compareByRank(rank: string) {
  return (a: Snapshot, b: Snapshot): number => {
    switch (rank) {
      case "intelligence_desc":
        return (b.reference_intelligence_score ?? -Infinity) -
          (a.reference_intelligence_score ?? -Infinity);
      case "cost_asc":
        return blendedPricePerMillion(a) - blendedPricePerMillion(b);
      case "latency_asc":
        return (a.median_latency_ms ?? Infinity) - (b.median_latency_ms ?? Infinity);
      case "context_desc":
        return (b.context_window_tokens ?? 0) - (a.context_window_tokens ?? 0);
      default:
        return 0;
    }
  };
}

function applyCriteria(models: Snapshot[], criteria: PresetCriteria): Snapshot[] {
  let filtered = [...models];

  // Phase 1: Hard filters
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
    // Lenient: only filter if measured AND over cap
    filtered = filtered.filter(
      (m) => m.median_latency_ms == null || m.median_latency_ms <= criteria.maxLatencyMs!,
    );
  }
  if (criteria.minContextTokens != null) {
    filtered = filtered.filter(
      (m) =>
        m.context_window_tokens != null &&
        m.context_window_tokens >= criteria.minContextTokens!,
    );
  }
  if (criteria.tagQuery) {
    filtered = filtered.filter((m) => {
      const tags = (m.tags ?? "").split(" ").filter(Boolean);
      return matchesTagQuery(tags, criteria.tagQuery!);
    });
  }

  // Phase 2: Dedup
  filtered = deduplicateModels(filtered);

  // Phase 3: Rank
  if (criteria.rank) {
    filtered.sort(compareByRank(criteria.rank));
  }

  // Phase 4: Diversify
  if (criteria.diverseArchitectures) {
    const seen = new Set<string>();
    filtered = filtered.filter((m) => {
      const arch = m.architecture_group_id ?? "unknown";
      if (seen.has(arch)) return false;
      seen.add(arch);
      return true;
    });
  }

  // Phase 5: Cap
  return filtered.slice(0, criteria.targetSize);
}

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const gpt4o = makeSnapshot();

const claude = makeSnapshot({
  id: "claude-sonnet-4-20250514",
  model_family_id: "claude_sonnet",
  publisher_id: "anthropic",
  canonical_snapshot_name: "claude-sonnet-4-20250514",
  architecture_group_id: "ADG-02",
  quality_tier_id: "frontier",
  primary_usecase_id: "generalist",
  input_cost_per_token: 0.000003,
  output_cost_per_token: 0.000015,
  median_latency_ms: 600,
  reference_intelligence_score: 55,
  context_window_tokens: 200000,
  tags: "usecase.generalist quality.frontier",
});

const deepseek = makeSnapshot({
  id: "deepseek-v3",
  model_family_id: "deepseek_v3",
  publisher_id: "deepseek",
  canonical_snapshot_name: "deepseek-v3",
  architecture_group_id: "ADG-10",
  quality_tier_id: "efficient",
  primary_usecase_id: "code",
  input_cost_per_token: 0.00000027,
  output_cost_per_token: 0.0000011,
  median_latency_ms: 200,
  reference_intelligence_score: 42,
  context_window_tokens: 64000,
  tags: "usecase.code quality.efficient license.open_weight",
  license_id: "open_weight",
});

const gemma = makeSnapshot({
  id: "gemma-3n",
  model_family_id: "gemma_3n",
  publisher_id: "google",
  canonical_snapshot_name: "gemma-3n",
  architecture_group_id: "ADG-15",
  quality_tier_id: "efficient",
  primary_usecase_id: "generalist",
  input_cost_per_token: 0.00000001,
  output_cost_per_token: 0.00000004,
  median_latency_ms: 100,
  reference_intelligence_score: 30,
  context_window_tokens: 32000,
  tags: "usecase.generalist quality.efficient license.open_weight pricing.free",
  license_id: "open_weight",
});

const allModels = [gpt4o, claude, deepseek, gemma];

// ---------------------------------------------------------------------------
// Tests — Hard filters (SPEC §6.3 phase 1)
// ---------------------------------------------------------------------------

describe("Filter pipeline — hard filters (SPEC §6.3)", () => {
  it("filters by single usecase", () => {
    const result = applyCriteria(allModels, { usecase: "code", targetSize: 100 });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("deepseek-v3");
  });

  it("filters by usecase array (IN match)", () => {
    const result = applyCriteria(allModels, {
      usecase: ["generalist", "code"],
      targetSize: 100,
    });
    expect(result).toHaveLength(4);
  });

  it("filters by quality tier", () => {
    const result = applyCriteria(allModels, { qualityTier: "frontier", targetSize: 100 });
    expect(result).toHaveLength(2);
    result.forEach((m) => expect(m.quality_tier_id).toBe("frontier"));
  });

  it("filters by license", () => {
    const result = applyCriteria(allModels, { license: "open_weight", targetSize: 100 });
    expect(result).toHaveLength(2);
    result.forEach((m) => expect(m.license_id).toBe("open_weight"));
  });

  it("filters by maxBlendedCostPerMillion", () => {
    // Gemma blended = ((3 * 0.01 + 0.04) / 4) * 1M = 0.0175 * 1M = 0.0175
    // DeepSeek blended = ((3 * 0.27 + 1.1) / 4) * 1M ≈ 0.4775
    const result = applyCriteria(allModels, {
      maxBlendedCostPerMillion: 1.0,
      targetSize: 100,
    });
    expect(result).toHaveLength(2); // gemma and deepseek
  });

  it("filters by maxLatencyMs (lenient — unmeasured pass)", () => {
    const modelWithNull = makeSnapshot({
      id: "test-no-latency",
      canonical_snapshot_name: "test-no-latency",
      median_latency_ms: null,
    });
    const result = applyCriteria([...allModels, modelWithNull], {
      maxLatencyMs: 300,
      targetSize: 100,
    });
    // gemma (100), deepseek (200), and test-no-latency (null) pass
    expect(result.length).toBeGreaterThanOrEqual(3);
  });

  it("filters by minContextTokens", () => {
    const result = applyCriteria(allModels, {
      minContextTokens: 100000,
      targetSize: 100,
    });
    expect(result).toHaveLength(2); // gpt4o (128k) and claude (200k)
  });

  it("applies multiple filters simultaneously", () => {
    const result = applyCriteria(allModels, {
      qualityTier: "efficient",
      license: "open_weight",
      targetSize: 100,
    });
    expect(result).toHaveLength(2); // deepseek and gemma
  });
});

// ---------------------------------------------------------------------------
// Tests — Tag query (SPEC §6.4)
// ---------------------------------------------------------------------------

describe("Filter pipeline — tag queries (SPEC §6.4)", () => {
  it("matches required tags (AND logic)", () => {
    const result = applyCriteria(allModels, {
      tagQuery: { required: ["quality.frontier", "usecase.generalist"] },
      targetSize: 100,
    });
    expect(result).toHaveLength(2); // gpt4o and claude
  });

  it("matches anyOf tags (OR logic)", () => {
    const result = applyCriteria(allModels, {
      tagQuery: { anyOf: ["pricing.free", "license.open_weight"] },
      targetSize: 100,
    });
    // deepseek has license.open_weight, gemma has both pricing.free and license.open_weight
    expect(result).toHaveLength(2);
  });

  it("combines required and anyOf", () => {
    const result = applyCriteria(allModels, {
      tagQuery: {
        required: ["quality.efficient"],
        anyOf: ["usecase.code", "usecase.generalist"],
      },
      targetSize: 100,
    });
    expect(result).toHaveLength(2); // deepseek and gemma
  });

  it("empty tag query matches all", () => {
    expect(matchesTagQuery(["foo", "bar"], {})).toBe(true);
  });

  it("parses space-separated preset to tag query", () => {
    const q = parsePresetToQuery("quality.frontier usecase.generalist");
    expect(q.required).toEqual(["quality.frontier", "usecase.generalist"]);
    expect(q.anyOf).toBeUndefined();
  });

  it("parses pipe-separated preset to anyOf", () => {
    const q = parsePresetToQuery("pricing.budget|pricing.free usecase.generalist");
    expect(q.required).toEqual(["usecase.generalist"]);
    expect(q.anyOf).toEqual(["pricing.budget", "pricing.free"]);
  });
});

// ---------------------------------------------------------------------------
// Tests — Deduplication (SPEC §6.3 phase 2)
// ---------------------------------------------------------------------------

describe("Filter pipeline — deduplication (SPEC §6.3)", () => {
  it("keeps cheapest model per canonical name", () => {
    const cheaper = makeSnapshot({
      id: "gpt-4o-openrouter",
      canonical_snapshot_name: "gpt-4o-2024-11-20",
      input_cost_per_token: 0.000002, // cheaper than the default
      output_cost_per_token: 0.000008,
    });
    const result = deduplicateModels([gpt4o, cheaper]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("gpt-4o-openrouter");
  });

  it("preserves models with different canonical names", () => {
    const result = deduplicateModels(allModels);
    expect(result).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// Tests — Ranking (SPEC §6.3 phase 3)
// ---------------------------------------------------------------------------

describe("Filter pipeline — ranking (SPEC §6.3)", () => {
  it("ranks by intelligence descending", () => {
    const result = applyCriteria(allModels, {
      rank: "intelligence_desc",
      targetSize: 100,
    });
    expect(result[0].id).toBe("claude-sonnet-4-20250514"); // score 55
    expect(result[1].id).toBe("gpt-4o-2024-11-20"); // score 48
  });

  it("ranks by cost ascending", () => {
    const result = applyCriteria(allModels, {
      rank: "cost_asc",
      targetSize: 100,
    });
    expect(result[0].id).toBe("gemma-3n"); // cheapest
  });

  it("ranks by latency ascending", () => {
    const result = applyCriteria(allModels, {
      rank: "latency_asc",
      targetSize: 100,
    });
    expect(result[0].id).toBe("gemma-3n"); // 100ms
    expect(result[1].id).toBe("deepseek-v3"); // 200ms
  });

  it("ranks by context descending", () => {
    const result = applyCriteria(allModels, {
      rank: "context_desc",
      targetSize: 100,
    });
    expect(result[0].id).toBe("claude-sonnet-4-20250514"); // 200k
    expect(result[1].id).toBe("gpt-4o-2024-11-20"); // 128k
  });
});

// ---------------------------------------------------------------------------
// Tests — Architecture diversity (SPEC §6.3 phase 4)
// ---------------------------------------------------------------------------

describe("Filter pipeline — architecture diversity (SPEC §6.3)", () => {
  it("keeps one model per architecture group", () => {
    const result = applyCriteria(allModels, {
      diverseArchitectures: true,
      targetSize: 100,
    });
    const archs = result.map((m) => m.architecture_group_id);
    const unique = new Set(archs);
    expect(unique.size).toBe(archs.length);
  });

  it("respects rank before diversifying", () => {
    // Add a second model in the same architecture group
    const gpt4oMini = makeSnapshot({
      id: "gpt-4o-mini-2024-07-18",
      canonical_snapshot_name: "gpt-4o-mini-2024-07-18",
      architecture_group_id: "ADG-04", // same as gpt4o
      quality_tier_id: "efficient",
      reference_intelligence_score: 35,
    });

    const result = applyCriteria([...allModels, gpt4oMini], {
      rank: "intelligence_desc",
      diverseArchitectures: true,
      targetSize: 100,
    });

    // The ADG-04 group should keep the higher-intelligence model (gpt4o, score 48)
    const adg04 = result.find((m) => m.architecture_group_id === "ADG-04");
    expect(adg04?.id).toBe("gpt-4o-2024-11-20");
  });
});

// ---------------------------------------------------------------------------
// Tests — Target size cap (SPEC §6.3 phase 5)
// ---------------------------------------------------------------------------

describe("Filter pipeline — target size cap (SPEC §6.3)", () => {
  it("caps output to targetSize", () => {
    const result = applyCriteria(allModels, { targetSize: 2 });
    expect(result).toHaveLength(2);
  });

  it("returns all if fewer than targetSize", () => {
    const result = applyCriteria(allModels, { targetSize: 100 });
    expect(result).toHaveLength(4);
  });
});
