/**
 * Preset groups and filter pipeline (SPEC §6).
 *
 * Migrated from lib/polls/src/lib/dial/presets.ts. The filter pipeline
 * is pure — no I/O, no side effects. It takes a model list and criteria
 * and returns the filtered subset.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Usecase = "generalist" | "code" | "domain";
export type QualityTier = "frontier" | "efficient" | "standard";
export type License = "open_weight" | "proprietary";
export type Modality = "text" | "vision_input" | "image_output";
export type Rank = "intelligence_desc" | "cost_asc" | "latency_asc" | "context_desc";

export interface TagQuery {
  required?: string[];
  anyOf?: string[];
}

export interface PresetCriteria {
  usecase?: Usecase | Usecase[];
  qualityTier?: QualityTier;
  license?: License;
  modality?: Modality;
  maxBlendedCostPerMillion?: number;
  maxLatencyMs?: number;
  minContextTokens?: number;
  tagQuery?: TagQuery;
  rank?: Rank;
  diverseArchitectures?: boolean;
  targetSize: number;
}

export interface PresetGroup {
  description: string;
  criteria: PresetCriteria;
}

/** Minimal model shape for the filter pipeline. */
export interface FilterableModel {
  id: string;
  canonical_snapshot_name: string;
  publisher_id: string;
  architecture_group_id: string | null;
  primary_usecase_id: string;
  quality_tier_id: string;
  primary_modality_id: string;
  license_id: string;
  tags: string | null;
  input_cost_per_token: number | null;
  output_cost_per_token: number | null;
  median_latency_ms: number | null;
  context_window_tokens: number | null;
  reference_intelligence_score: number | null;
  max_input_tokens?: number | null;
}

// ---------------------------------------------------------------------------
// Preset groups (SPEC §6.2)
// ---------------------------------------------------------------------------

export const PRESET_GROUPS: Record<string, PresetGroup> = {
  broad: {
    description: "Wide net across usecases, architecturally diverse",
    criteria: {
      usecase: ["generalist", "code"],
      rank: "intelligence_desc",
      diverseArchitectures: true,
      targetSize: 100,
    },
  },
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
  frontier_generalist: {
    description: "Frontier quality + generalist usecase",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 40,
    },
  },
  efficient_generalist: {
    description: "Efficient tier + generalist",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "efficient",
      rank: "cost_asc",
      targetSize: 30,
    },
  },
  open_code: {
    description: "Open-weight code models",
    criteria: {
      usecase: "code",
      license: "open_weight",
      rank: "intelligence_desc",
      targetSize: 20,
    },
  },
  long_context_generalist: {
    description: ">= 128k context, generalist",
    criteria: {
      usecase: ["generalist", "code"],
      minContextTokens: 128000,
      rank: "intelligence_desc",
      targetSize: 30,
    },
  },
  multimodal_frontier: {
    description: "Frontier + vision input",
    criteria: {
      qualityTier: "frontier",
      modality: "vision_input",
      rank: "intelligence_desc",
      targetSize: 20,
    },
  },
  fast_and_cheap: {
    description: "Budget pricing, low latency",
    criteria: {
      usecase: ["generalist", "code"],
      maxBlendedCostPerMillion: 2.0,
      rank: "latency_asc",
      targetSize: 20,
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
  generalist: {
    description: "Generalist usecase, any tier",
    criteria: {
      usecase: ["generalist", "code"],
      rank: "intelligence_desc",
      targetSize: 100,
    },
  },
  code: {
    description: "Code usecase, any tier",
    criteria: {
      usecase: "code",
      rank: "intelligence_desc",
      targetSize: 30,
    },
  },
  frontier: {
    description: "Frontier tier, any usecase",
    criteria: {
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 50,
    },
  },
  efficient: {
    description: "Efficient tier, any usecase",
    criteria: {
      qualityTier: "efficient",
      rank: "cost_asc",
      targetSize: 30,
    },
  },
  multimodal: {
    description: "Vision input models",
    criteria: {
      modality: "vision_input",
      rank: "intelligence_desc",
      targetSize: 30,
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

export const DEFAULT_PRESET = "fast_and_cheap";

// ---------------------------------------------------------------------------
// Filter pipeline (SPEC §6.3)
// ---------------------------------------------------------------------------

export function blendedPricePerMillion(m: FilterableModel): number {
  if (m.input_cost_per_token == null || m.output_cost_per_token == null) return Infinity;
  return ((3 * m.input_cost_per_token + m.output_cost_per_token) / 4) * 1_000_000;
}

export function matchesTagQuery(modelTags: string[], query: TagQuery): boolean {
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

export function parsePresetToQuery(preset: string): TagQuery {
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

function deduplicateModels<T extends FilterableModel>(models: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const m of models) {
    const key = m.canonical_snapshot_name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }

  const result: T[] = [];
  for (const group of groups.values()) {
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

function compareByRank(rank: Rank) {
  return (a: FilterableModel, b: FilterableModel): number => {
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

export function applyCriteria<T extends FilterableModel>(
  models: T[],
  criteria: PresetCriteria,
): T[] {
  let filtered = [...models];

  // Phase 1: Hard filters
  if (criteria.usecase) {
    const usecases = Array.isArray(criteria.usecase) ? criteria.usecase : [criteria.usecase];
    filtered = filtered.filter((m) => usecases.includes(m.primary_usecase_id as Usecase));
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

/**
 * Returns true if every space-separated token in the expression is in
 * explicit `category.tag` dotted form (per SPEC §5.3).
 *
 * Pipe-separated OR alternatives within a token each must also be dotted.
 * Examples:
 *   "quality.frontier usecase.generalist" → true
 *   "pricing.budget|pricing.free usecase.generalist" → true
 *   "frontier" → false (bare word, no dot)
 *   "quality.frontier openweight" → false (second token is bare)
 */
function isValidAdHocTagExpression(preset: string): boolean {
  const tokens = preset.trim().split(/\s+/);
  for (const token of tokens) {
    const alternatives = token.split("|");
    for (const alt of alternatives) {
      if (!alt.includes(".")) return false;
    }
  }
  return true;
}

export function parsePresetToCriteria(preset: string): PresetCriteria {
  const group = PRESET_GROUPS[preset];
  if (group) return group.criteria;

  // Ad-hoc tag queries require explicit category.tag dotted syntax (SPEC §9.6).
  // A bare word that is neither a known preset nor a dotted token is invalid.
  if (!isValidAdHocTagExpression(preset)) {
    throw new Error(`Invalid preset: ${preset}`);
  }

  const tagQuery = parsePresetToQuery(preset);
  return { tagQuery, targetSize: 20 };
}

export function discoverTags(models: FilterableModel[]): Record<string, string[]> {
  const categories: Record<string, Set<string>> = {};
  for (const m of models) {
    if (!m.tags) continue;
    for (const tag of m.tags.split(" ")) {
      const dotIdx = tag.indexOf(".");
      if (dotIdx === -1) continue;
      const category = tag.slice(0, dotIdx);
      const value = tag.slice(dotIdx + 1);
      if (!categories[category]) categories[category] = new Set();
      categories[category].add(value);
    }
  }

  const result: Record<string, string[]> = {};
  for (const [cat, values] of Object.entries(categories)) {
    result[cat] = Array.from(values).sort();
  }
  return result;
}
