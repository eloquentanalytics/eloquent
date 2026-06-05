import { config } from "../config.js";

/**
 * Schema for the `model_info` object returned on each model entry from
 * `GET /v1/models`. Mirrors the canonical schema string published by the
 * EloquentProxy at runtime in `model_info_schema` — the proxy is the source
 * of truth for the shape of this object.
 *
 * Covers both:
 *
 * 1. **Registry fields** — set by the Eloquent Registry during onboarding.
 *    Present on all managed models.
 * 2. **LiteLLM-native fields** — merged by LiteLLM from its internal model
 *    cost database at runtime. Present on direct-provider models, absent on
 *    marketplace models. All LiteLLM fields are optional / nullable.
 *
 * Not all fields are present on every model — fields are omitted when
 * unknown. Treat absent booleans as false, absent numbers as unknown.
 *
 * Filter on `managed_by === "eloquent_registry"` to separate curated
 * registry models from wildcard-routed passthrough models.
 */
export interface ModelInfo {

  // ═══════════════════════════════════════════════════════════════════
  // REGISTRY FIELDS — set by the Eloquent Registry
  // ═══════════════════════════════════════════════════════════════════

  // ── Identity ──────────────────────────────────────────────────────

  /** Unique model identifier. Format: `{access_technology}::{serving_provider}::{publisher}::{snapshot}`. */
  id: string;

  /** Always `"eloquent_registry"` for registry-managed models. */
  managed_by: string;

  /** Catalog / friendly name for this route. Example: `"gpt-4o-mini"` */
  model_alias_id: string;

  /** Underlying versioned endpoint the provider serves. Example: `"gpt-4o-2024-11-20"` */
  snapshot_model_id: string;

  /** First segment of `id`. Example: `"direct_openai"`, `"openrouter"` */
  access_technology_id: string;

  /** Second segment of `id`. Example: `"openai"`, `"together"`, `"openrouter"` */
  serving_provider_id: string;

  /** Organization that created the model. Example: `"openai"` */
  publisher_id: string;

  /** Groups related snapshots and aliases. Example: `"gpt_4o"` */
  model_family_id: string;

  /** Capability combination this entry represents. Always `"base"` for the primary entry. */
  capability_profile_id: string;

  /** Key in `litellm_settings` where this schema definition is stored. */
  schema_setting_name: string;

  /** Provider-agnostic canonical name. Example: `"gpt-4o-2024-11-20"` */
  canonical_snapshot_name: string;

  /** Manual-facing architecture id. Classifies neural architecture for diversity analysis. */
  architecture_group_id?: string;

  /** Primary intended use by precedence. */
  primary_usecase_id: "generalist" | "code" | "domain" | "image_generation";

  /** Primary quality/cost positioning tier. */
  quality_tier_id: "frontier" | "efficient" | "standard";

  /** Primary input/output modality by precedence. */
  primary_modality_id: "text" | "vision_input" | "image_output";

  /** Model weight availability. */
  license_id: "open_weight" | "proprietary";

  /**
   * Space-separated hierarchical tags using `category.tag_name` format.
   * Curated: `usecase.*`, `quality.*`, `modality.*`, `license.open_weight`.
   * Auto-derived: `provider.*`, `publisher.*`, `arch.*`, `pricing.*`, `route.*`,
   *   `context.long`, `context.ultra`, `speed.*`, `modality.multimodal`,
   *   `license.proprietary`, `usecase.generalist`.
   */
  tags: string;

  // ── Capability Modes ─────────────────────────────────────────────

  /** How tool/function calling is supported. */
  tools_mode_id: "native" | "none";

  /** How chain-of-thought reasoning is supported. */
  reasoning_mode_id: "always" | "optional" | "none";

  /** How web search is supported. `"always"` for search-first models (e.g. Perplexity sonar). */
  search_mode_id: "always" | "optional" | "none";

  // ── Catalog Capabilities ───────────────────────────────────────────

  supports_function_calling: boolean;
  supports_reasoning: boolean;
  supports_web_search: boolean;

  // ── Context Window ────────────────────────────────────────────────

  max_input_tokens?: number;
  max_output_tokens?: number;

  // ── Pricing ───────────────────────────────────────────────────────

  /** Cost in USD per input token. Example: `2.5e-06` ($2.50/1M tokens) */
  input_cost_per_token?: number;

  /** Cost in USD per output token. Example: `1e-05` ($10.00/1M tokens) */
  output_cost_per_token?: number;

  // ── Performance ───────────────────────────────────────────────────

  median_latency_ms?: number;
  median_ttfb_ms?: number;
  onboarded_at?: string;

  // ── Artificial Analysis Reference Data ──────────────────────────

  reference_score_status: "measured" | "unmeasured" | "not_applicable";

  /** AA Intelligence Index score (composite benchmark). Higher is better. */
  reference_intelligence_score?: number;

  /** AA blended price per 1M tokens (3:1 input:output ratio) in USD. */
  reference_blended_price?: number;

  reference_tokens_per_second?: number;
  reference_time_to_first_chunk_in_seconds?: number;

  // ── Lifecycle ─────────────────────────────────────────────────────

  released_at?: string;
  scheduled_retirement_at?: string;
  deprecated_at?: string;

  // ── Architecture and Training ─────────────────────────────────────

  total_params_b?: number;
  active_params_b?: number;
  params_provenance?: "publisher_disclosed" | "third_party_estimate" | "unknown";
  alignment_method_id?: "rlhf" | "constitutional_ai" | "dpo" | "grpo" | "hybrid" | "sft_only";
  tokenizer_family_id?: "bpe_cl100k" | "bpe_o200k" | "bpe_claude" | "sentencepiece_gemma" | "bpe_llama3" | "sentencepiece_mistral" | "bpe_tekken" | "bpe_deepseek" | "bpe_qwen";

  // ═══════════════════════════════════════════════════════════════════
  // LITELLM-NATIVE FIELDS — merged from LiteLLM's internal cost DB.
  // Present on direct-provider models, absent on marketplace models.
  // ═══════════════════════════════════════════════════════════════════

  // ── LiteLLM Internal ──────────────────────────────────────────────

  db_model?: boolean;
  key?: string;
  litellm_provider?: string;
  mode?: string | null;
  max_tokens?: number | null;

  // ── Prompt Cache Pricing ──────────────────────────────────────────

  cache_creation_input_token_cost?: number | null;
  cache_creation_input_token_cost_above_200k_tokens?: number | null;
  cache_creation_input_token_cost_above_1hr?: number | null;
  cache_read_input_token_cost?: number | null;
  cache_read_input_token_cost_above_200k_tokens?: number | null;
  cache_read_input_token_cost_above_272k_tokens?: number | null;
  cache_read_input_token_cost_flex?: number | null;
  cache_read_input_token_cost_priority?: number | null;

  // ── Extended Input Pricing ────────────────────────────────────────

  input_cost_per_token_flex?: number | null;
  input_cost_per_token_priority?: number | null;
  input_cost_per_token_batches?: number | null;
  input_cost_per_token_above_128k_tokens?: number | null;
  input_cost_per_token_above_200k_tokens?: number | null;
  input_cost_per_token_above_272k_tokens?: number | null;
  input_cost_per_character?: number | null;
  input_cost_per_query?: number | null;
  input_cost_per_second?: number | null;
  input_cost_per_audio_token?: number | null;
  input_cost_per_audio_per_second?: number | null;
  input_cost_per_image?: number | null;
  input_cost_per_image_token?: number | null;
  input_cost_per_video_per_second?: number | null;

  // ── Extended Output Pricing ───────────────────────────────────────

  output_cost_per_token_flex?: number | null;
  output_cost_per_token_priority?: number | null;
  output_cost_per_token_batches?: number | null;
  output_cost_per_token_above_128k_tokens?: number | null;
  output_cost_per_token_above_200k_tokens?: number | null;
  output_cost_per_token_above_272k_tokens?: number | null;
  output_cost_per_character?: number | null;
  output_cost_per_character_above_128k_tokens?: number | null;
  output_cost_per_second?: number | null;
  output_cost_per_audio_token?: number | null;
  output_cost_per_image?: number | null;
  output_cost_per_image_token?: number | null;
  output_cost_per_video_per_second?: number | null;
  output_cost_per_reasoning_token?: number | null;
  output_vector_size?: number | null;

  // ── Specialized Pricing ───────────────────────────────────────────

  citation_cost_per_token?: number | null;
  annotation_cost_per_page?: number | null;
  ocr_cost_per_page?: number | null;
  search_context_cost_per_query?: Record<string, number> | null;
  tiered_pricing?: Record<string, unknown> | null;

  // ── Extended Capabilities (LiteLLM) ───────────────────────────────

  supports_vision?: boolean | null;
  supports_tool_choice?: boolean | null;
  supports_assistant_prefill?: boolean | null;
  supports_prompt_caching?: boolean | null;
  supports_audio_input?: boolean | null;
  supports_audio_output?: boolean | null;
  supports_pdf_input?: boolean | null;
  supports_embedding_image_input?: boolean | null;
  supports_native_streaming?: boolean | null;
  supports_response_schema?: boolean | null;
  supports_system_messages?: boolean | null;
  supports_url_context?: boolean | null;
  supports_computer_use?: boolean | null;
  uses_embed_content?: boolean | null;

  // ── Rate Limits (LiteLLM) ─────────────────────────────────────────

  tpm?: number | null;
  rpm?: number | null;

  // ── Other LiteLLM Fields ──────────────────────────────────────────

  supported_openai_params?: string[] | null;
  provider_specific_entry?: Record<string, unknown> | null;
}

export interface ModelsResponse {
  object: "list";
  schema_setting_name: string;
  model_info_schema?: string;
  data: Array<{
    model_name: string;
    model_info: ModelInfo;
  }>;
}

interface CacheEntry {
  models: ModelInfo[];
  fetchedAt: Date;
  expiresAt: Date;
}

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let cache: CacheEntry | null = null;

/**
 * Fetch model registry from EloquentProxy /v1/models.
 * Results are cached for 1 hour.
 */
export async function fetchModelRegistry(
  forceRefresh = false
): Promise<ModelInfo[]> {
  const now = new Date();

  if (!forceRefresh && cache && cache.expiresAt > now) {
    return cache.models;
  }

  const url = `${config.COMPLETE_BASE_URL}/v1/models`;
  const headers = {
    Authorization: `Bearer ${config.ELOQUENT_API_KEY}`,
    Accept: "application/json",
  };

  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Failed to fetch model registry: ${response.status} ${text.slice(0, 200)}`
    );
  }

  const data = (await response.json()) as ModelsResponse;

  // Filter to chat-capable models. `mode` is LiteLLM-native and absent on many
  // marketplace models — treat missing as chat.
  const NON_CHAT_MODES = new Set(["image_generation", "embedding", "audio", "responses"]);
  const NON_CHAT_USECASES = new Set<ModelInfo["primary_usecase_id"]>(["image_generation"]);
  const models = data.data
    .map((entry) => entry.model_info)
    .filter((info) => {
      if (info.primary_usecase_id && NON_CHAT_USECASES.has(info.primary_usecase_id)) return false;
      if (info.mode && NON_CHAT_MODES.has(info.mode)) return false;
      return true;
    });

  cache = {
    models,
    fetchedAt: now,
    expiresAt: new Date(now.getTime() + CACHE_TTL_MS),
  };

  return models;
}

/**
 * Get all models with a specific tag.
 */
export async function getModelsByTag(tag: string): Promise<ModelInfo[]> {
  const models = await fetchModelRegistry();
  return models.filter((m) => (m.tags ?? "").split(" ").includes(tag));
}

/**
 * Get all models from a specific architecture group.
 */
export async function getModelsByArchitecture(
  architectureGroupId: string
): Promise<ModelInfo[]> {
  const models = await fetchModelRegistry();
  return models.filter((m) => m.architecture_group_id === architectureGroupId);
}

/**
 * Get all unique architecture groups in the registry.
 */
export async function getAllArchitectureGroups(): Promise<string[]> {
  const models = await fetchModelRegistry();
  const groups = new Set(
    models.map((m) => m.architecture_group_id).filter(Boolean) as string[]
  );
  return Array.from(groups).sort();
}

/**
 * Get one model per architecture group for diversity.
 */
export async function getArchitectureDiverseModels(
  preferredTags: string[] = []
): Promise<ModelInfo[]> {
  const models = await fetchModelRegistry();
  const groups = new Map<string, ModelInfo>();

  for (const model of models) {
    const group = model.architecture_group_id ?? "unknown";

    if (!groups.has(group)) {
      groups.set(group, model);
      continue;
    }

    if (preferredTags.length > 0) {
      const currentTags = (groups.get(group)!.tags ?? "").split(" ");
      const candidateTags = (model.tags ?? "").split(" ");

      const currentMatches = currentTags.filter((t) =>
        preferredTags.includes(t)
      ).length;
      const candidateMatches = candidateTags.filter((t) =>
        preferredTags.includes(t)
      ).length;

      if (candidateMatches > currentMatches) {
        groups.set(group, model);
      }
    }
  }

  return Array.from(groups.values());
}

/**
 * Deduplicate models by canonical_snapshot_name; prefer cheapest route.
 */
export function deduplicateModels(models: ModelInfo[]): ModelInfo[] {
  const canonicalMap = new Map<string, ModelInfo>();

  for (const model of models) {
    const canonical = model.canonical_snapshot_name;

    if (!canonicalMap.has(canonical)) {
      canonicalMap.set(canonical, model);
      continue;
    }

    const current = canonicalMap.get(canonical)!;
    const currentInputCost = current.input_cost_per_token ?? Infinity;
    const candidateInputCost = model.input_cost_per_token ?? Infinity;

    if (candidateInputCost < currentInputCost) {
      canonicalMap.set(canonical, model);
    } else if (
      candidateInputCost === currentInputCost &&
      (model.output_cost_per_token ?? Infinity) <
        (current.output_cost_per_token ?? Infinity)
    ) {
      canonicalMap.set(canonical, model);
    }
  }

  return Array.from(canonicalMap.values());
}

/**
 * Get models sorted by input cost (cheapest first).
 */
export async function getCheapestModels(limit = 10): Promise<ModelInfo[]> {
  const models = await fetchModelRegistry();
  return models
    .filter((m) => m.input_cost_per_token != null)
    .sort((a, b) => {
      const aCost = a.input_cost_per_token ?? Infinity;
      const bCost = b.input_cost_per_token ?? Infinity;
      return aCost - bCost;
    })
    .slice(0, limit);
}

/**
 * Get models sorted by median latency (fastest first).
 */
export async function getFastestModels(limit = 10): Promise<ModelInfo[]> {
  const models = await fetchModelRegistry();
  return models
    .filter((m) => m.median_latency_ms != null)
    .sort((a, b) => {
      const aLatency = a.median_latency_ms ?? Infinity;
      const bLatency = b.median_latency_ms ?? Infinity;
      return aLatency - bLatency;
    })
    .slice(0, limit);
}

/**
 * Find a model by its ID or alias.
 */
export async function findModel(
  idOrAlias: string
): Promise<ModelInfo | null> {
  const models = await fetchModelRegistry();
  return (
    models.find(
      (m) =>
        m.id === idOrAlias ||
        m.model_alias_id === idOrAlias ||
        m.snapshot_model_id === idOrAlias
    ) ?? null
  );
}
