import {
  fetchModelRegistry,
  deduplicateModels,
  type ModelInfo,
} from "../model-registry.js";

export interface PresetProposer {
  specialistId: string;
  modelId: string;
}

export interface Preset {
  description: string;
  proposers: PresetProposer[];
}

export const DEFAULT_BATCH_SIZE = 10;

// ── Tag query types (escape hatch for raw tag strings) ──

/**
 * A tag query filters models by their space-separated tags.
 * - `required`: ALL listed tags must be present (AND)
 * - `anyOf`:    at least ONE listed tag must be present (OR)
 */
export interface TagQuery {
  required?: string[];
  anyOf?: string[];
}

// ── Preset criteria: structured filter over ModelInfo fields ──

export type Usecase = "generalist" | "code" | "domain";
export type QualityTier = "frontier" | "efficient" | "standard";
export type License = "open_weight" | "proprietary";
export type Modality = "text" | "vision_input" | "image_output";
export type Rank =
  | "intelligence_desc"
  | "cost_asc"
  | "latency_asc"
  | "context_desc";

/**
 * Structured criteria for a preset. Filters use `ModelInfo` enum + numeric
 * fields directly (not tag string-matching), which is more reliable than
 * tag intersection when the registry's tagging is sparse.
 */
export interface PresetCriteria {
  // ── Hard filters (all must pass) ──
  /**
   * Match if the model's `primary_usecase_id` equals the given value or is in
   * the given list. The built-in generalist presets pass `["generalist", "code"]`
   * because code-specialized models are valuable voters on most non-code polls
   * too — the registry's narrow `code` tagging shouldn't exclude them from the
   * broad/fast/strong panels.
   */
  usecase?: Usecase | Usecase[];
  qualityTier?: QualityTier;
  license?: License;
  modality?: Modality;

  /** Max blended cost per million tokens, using AA's 3:1 input/output ratio. */
  maxBlendedCostPerMillion?: number;

  /**
   * Max measured latency in ms. Lenient: models with no latency measurement
   * are NOT disqualified (otherwise we'd silently drop ~half the registry).
   */
  maxLatencyMs?: number;

  minContextTokens?: number;

  /** Raw tag query — escape hatch for arbitrary user-supplied tag strings. */
  tagQuery?: TagQuery;

  // ── Ordering ──
  rank?: Rank;

  /** Keep only one model per architecture_group_id (applied after rank). */
  diverseArchitectures?: boolean;

  /** Hard cap on roster size after filter+rank+diversify. */
  targetSize: number;
}

export interface PresetGroup {
  description: string;
  criteria: PresetCriteria;
}

// ── Named preset groups ──

/**
 * Curated preset groups. Each maps to a structured `PresetCriteria` that
 * filters by enum/numeric fields rather than just tags. Arbitrary tag
 * strings (e.g. `"quality.frontier usecase.code"`) can also be passed as
 * a preset — they get parsed into a `TagQuery` and wrapped as criteria.
 */
export const PRESET_GROUPS: Record<string, PresetGroup> = {
  // ── Public-facing presets (advertised on llms.txt, WebMCP, typed client) ──
  broad: {
    description: "Broadest generalist coverage, top by intelligence",
    criteria: {
      usecase: ["generalist", "code"],
      rank: "intelligence_desc",
      targetSize: 100,
    },
  },
  fast: {
    description: "Cheap generalists, ordered by measured latency",
    criteria: {
      usecase: ["generalist", "code"],
      maxBlendedCostPerMillion: 1.0,
      rank: "latency_asc",
      targetSize: 50,
    },
  },
  strong: {
    description: "Frontier-tier generalists, ordered by intelligence",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 40,
    },
  },

  // ── Compound groups ──
  frontier_generalist: {
    description: "Best general-purpose models",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 40,
    },
  },
  efficient_generalist: {
    description: "Cost-effective general-purpose models",
    criteria: {
      usecase: ["generalist", "code"],
      qualityTier: "efficient",
      rank: "cost_asc",
      targetSize: 30,
    },
  },
  open_code: {
    description: "Open-weight coding models",
    criteria: {
      usecase: "code",
      license: "open_weight",
      rank: "intelligence_desc",
      targetSize: 20,
    },
  },
  long_context_generalist: {
    description: "Long-context generalists (128k+)",
    criteria: {
      usecase: ["generalist", "code"],
      minContextTokens: 128_000,
      rank: "context_desc",
      targetSize: 30,
    },
  },
  multimodal_frontier: {
    description: "Top-tier multimodal models",
    criteria: {
      qualityTier: "frontier",
      tagQuery: { required: ["modality.multimodal"] },
      rank: "intelligence_desc",
      targetSize: 20,
    },
  },
  fast_and_cheap: {
    description: "Budget-priced generalist models, ordered by cost",
    criteria: {
      usecase: ["generalist", "code"],
      maxBlendedCostPerMillion: 1.0,
      rank: "cost_asc",
      targetSize: 30,
    },
  },
  budget: {
    description: "Budget or free models (blended < $1/M)",
    criteria: {
      maxBlendedCostPerMillion: 1.0,
      rank: "cost_asc",
      targetSize: 50,
    },
  },

  // ── Single-dimension groups ──
  generalist: {
    description: "All generalist models",
    criteria: {
      usecase: ["generalist", "code"],
      rank: "intelligence_desc",
      targetSize: 100,
    },
  },
  code: {
    description: "All coding-specialized models",
    criteria: {
      usecase: "code",
      rank: "intelligence_desc",
      targetSize: 30,
    },
  },
  frontier: {
    description: "All frontier-quality models",
    criteria: {
      qualityTier: "frontier",
      rank: "intelligence_desc",
      targetSize: 40,
    },
  },
  efficient: {
    description: "All efficient-tier models",
    criteria: {
      qualityTier: "efficient",
      rank: "cost_asc",
      targetSize: 50,
    },
  },
  multimodal: {
    description: "All multimodal models",
    criteria: {
      tagQuery: { required: ["modality.multimodal"] },
      rank: "intelligence_desc",
      targetSize: 50,
    },
  },
  open_weight: {
    description: "All open-weight models",
    criteria: {
      license: "open_weight",
      rank: "intelligence_desc",
      targetSize: 50,
    },
  },
};

/** Default preset for new polls when the client omits `preset`. */
export const DEFAULT_PRESET = "fast_and_cheap";

/**
 * Resolve which preset name to use for a poll request.
 * When the client sends `model_selection_hint` without `preset`, returns `undefined` so
 * intelligent model selection runs instead of preset resolution.
 */
export function resolvePollPreset(
  preset: string | undefined,
  modelSelectionHint: string | undefined
): string | undefined {
  const trimmed = preset?.trim();
  if (trimmed) return trimmed;
  if (modelSelectionHint?.trim()) return undefined;
  return DEFAULT_PRESET;
}

// ── Tag query parsing & matching (still exposed for raw queries) ──

/**
 * Parse a raw tag string into a TagQuery.
 *
 * Accepts:
 * - Space-separated AND query: "quality.frontier usecase.generalist"
 * - Pipe-separated OR within a token: "pricing.budget|pricing.free"
 * - Mixed: "pricing.budget|pricing.free usecase.generalist"
 *
 * Named preset groups are NOT looked up here — use `parsePresetToCriteria`
 * for that.
 */
export function parsePresetToQuery(preset: string): TagQuery {
  const tokens = preset.split(/\s+/).filter(Boolean);
  const required: string[] = [];
  const anyOf: string[] = [];

  for (const token of tokens) {
    if (token.includes("|")) {
      anyOf.push(...token.split("|").filter(Boolean));
    } else {
      required.push(token);
    }
  }

  return {
    ...(required.length > 0 ? { required } : {}),
    ...(anyOf.length > 0 ? { anyOf } : {}),
  };
}

/** Check whether a model's tags satisfy a TagQuery. */
export function matchesQuery(modelTags: string[], query: TagQuery): boolean {
  if (query.required && query.required.length > 0) {
    if (!query.required.every((tag) => modelTags.includes(tag))) {
      return false;
    }
  }
  if (query.anyOf && query.anyOf.length > 0) {
    if (!query.anyOf.some((tag) => modelTags.includes(tag))) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve a preset name to its criteria. Looks up named groups first; falls
 * back to parsing the string as a raw tag query.
 */
export function parsePresetToCriteria(preset: string): PresetCriteria {
  const named = PRESET_GROUPS[preset];
  if (named) return named.criteria;

  const tagQuery = parsePresetToQuery(preset);
  return { tagQuery, targetSize: 100 };
}

// ── Criteria evaluation pipeline ──

/**
 * Blended price per million tokens. Uses AA's industry-standard 3:1
 * input:output ratio. Returns 0 for models with no pricing info.
 */
function blendedPricePerMillion(m: ModelInfo): number {
  const inp = (m.input_cost_per_token ?? 0) * 1_000_000;
  const out = (m.output_cost_per_token ?? 0) * 1_000_000;
  return (3 * inp + out) / 4;
}

function compareByRank(
  rank: Rank
): (a: ModelInfo, b: ModelInfo) => number {
  switch (rank) {
    case "intelligence_desc":
      return (a, b) =>
        (b.reference_intelligence_score ?? -1) -
        (a.reference_intelligence_score ?? -1);
    case "cost_asc":
      return (a, b) =>
        blendedPricePerMillion(a) - blendedPricePerMillion(b);
    case "latency_asc":
      return (a, b) =>
        (a.median_latency_ms ?? Infinity) - (b.median_latency_ms ?? Infinity);
    case "context_desc":
      return (a, b) => (b.max_input_tokens ?? 0) - (a.max_input_tokens ?? 0);
  }
}

/**
 * Apply a criteria object to a model list: filter → dedup → rank →
 * diversify → cap. Pure function over `ModelInfo[]`; no I/O.
 */
export function applyCriteria(
  models: ModelInfo[],
  criteria: PresetCriteria
): ModelInfo[] {
  let filtered = models;

  // Hard filters using structured fields (more reliable than tag matching)
  if (criteria.usecase) {
    const allowed = Array.isArray(criteria.usecase)
      ? new Set<Usecase>(criteria.usecase)
      : new Set<Usecase>([criteria.usecase]);
    filtered = filtered.filter((m) => allowed.has(m.primary_usecase_id as Usecase));
  }
  if (criteria.qualityTier) {
    filtered = filtered.filter(
      (m) => m.quality_tier_id === criteria.qualityTier
    );
  }
  if (criteria.license) {
    filtered = filtered.filter((m) => m.license_id === criteria.license);
  }
  if (criteria.modality) {
    filtered = filtered.filter((m) => m.primary_modality_id === criteria.modality);
  }
  if (criteria.maxBlendedCostPerMillion != null) {
    const max = criteria.maxBlendedCostPerMillion;
    filtered = filtered.filter((m) => blendedPricePerMillion(m) <= max);
  }
  if (criteria.maxLatencyMs != null) {
    const max = criteria.maxLatencyMs;
    // Lenient: only filter out models with a MEASURED latency over the cap.
    // Unmeasured models pass through (rank will sort them to the bottom).
    filtered = filtered.filter(
      (m) => m.median_latency_ms == null || m.median_latency_ms <= max
    );
  }
  if (criteria.minContextTokens != null) {
    const min = criteria.minContextTokens;
    filtered = filtered.filter((m) => (m.max_input_tokens ?? 0) >= min);
  }
  if (criteria.tagQuery) {
    const q = criteria.tagQuery;
    filtered = filtered.filter((m) => {
      const tags = (m.tags ?? "").split(" ").filter(Boolean);
      return matchesQuery(tags, q);
    });
  }

  filtered = deduplicateModels(filtered);

  if (criteria.rank) {
    filtered = [...filtered].sort(compareByRank(criteria.rank));
  }

  if (criteria.diverseArchitectures) {
    const seen = new Set<string>();
    const diverse: ModelInfo[] = [];
    for (const m of filtered) {
      const g = m.architecture_group_id ?? "unknown";
      if (seen.has(g)) continue;
      seen.add(g);
      diverse.push(m);
    }
    filtered = diverse;
  }

  return filtered.slice(0, criteria.targetSize);
}

// ── Preset resolution ──

function makeProposer(m: ModelInfo): PresetProposer {
  const parts = m.id.split("::");
  const snapshotId = parts[parts.length - 1] || m.id;
  const specialistId = snapshotId.replace(/-\d{8}$/, "").slice(0, 30);
  return { specialistId, modelId: m.id };
}

/**
 * Resolve a preset (named group or raw tag query) to a Preset with models.
 * Throws if the preset name is unknown AND parses to an empty tag query.
 */
export async function getPreset(name: string): Promise<Preset> {
  const criteria = parsePresetToCriteria(name);

  const hasAnyField =
    criteria.usecase !== undefined ||
    criteria.qualityTier !== undefined ||
    criteria.license !== undefined ||
    criteria.modality !== undefined ||
    criteria.maxBlendedCostPerMillion !== undefined ||
    criteria.maxLatencyMs !== undefined ||
    criteria.minContextTokens !== undefined ||
    (criteria.tagQuery !== undefined &&
      ((criteria.tagQuery.required?.length ?? 0) > 0 ||
        (criteria.tagQuery.anyOf?.length ?? 0) > 0));

  if (!hasAnyField) {
    const available = Object.keys(PRESET_GROUPS).join(", ");
    throw new Error(
      `Invalid preset: "${name}". Use a named group (${available}) or space-separated tags.`
    );
  }

  const allModels = await fetchModelRegistry();
  const selected = applyCriteria(allModels, criteria);
  const proposers = selected.map(makeProposer);

  const namedGroup = PRESET_GROUPS[name];
  const description = namedGroup?.description ?? `Models matching: ${name}`;

  return { description, proposers };
}

// ── Tag discovery ──

/**
 * Discover all unique tags from the registry, grouped by category.
 */
export async function discoverTags(): Promise<Record<string, string[]>> {
  const allModels = await fetchModelRegistry();
  const tagSet = new Set<string>();

  for (const m of allModels) {
    for (const tag of (m.tags ?? "").split(" ").filter(Boolean)) {
      tagSet.add(tag);
    }
  }

  const categories: Record<string, string[]> = {};
  for (const tag of tagSet) {
    const dotIdx = tag.indexOf(".");
    const category = dotIdx > 0 ? tag.slice(0, dotIdx) : "_flat";
    if (!categories[category]) categories[category] = [];
    categories[category].push(tag);
  }

  for (const cat of Object.keys(categories)) {
    categories[cat].sort();
  }

  return categories;
}
