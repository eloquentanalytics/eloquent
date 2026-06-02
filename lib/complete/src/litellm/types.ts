/**
 * Schema for the `model_info` object returned on each model entry from
 * `GET /model/info`. Mirrors the canonical schema embedded in the proxy's
 * `litellm_settings.model_info_schema` (key named by `schema_setting_name`).
 *
 * It covers two additive, non-conflicting field sources:
 *
 * 1. Registry fields — set by the Eloquent Registry during `er sync render` /
 *    `er sync apply`. Guaranteed present on models where
 *    `managed_by === "eloquent_registry"`.
 * 2. LiteLLM-native fields — merged by LiteLLM from its internal model cost
 *    database at runtime. Present only on models that match the cost DB
 *    (typically direct-provider models), absent on marketplace routes. All
 *    nullable.
 *
 * IMPORTANT: the required (non-optional) registry fields below are only
 * guaranteed on managed models. `LiteLLMClient.fetchModels()` returns ALL
 * entries including wildcard / passthrough routes where these are absent —
 * filter to `managed_by === "eloquent_registry"` (e.g. `managedOnly: true`)
 * before relying on required fields.
 *
 * Treat absent booleans as false, absent numbers as unknown.
 */
export interface ModelInfo {
  // ═══════════════════════════════════════════════════════════════
  // REGISTRY FIELDS — set by the Eloquent Registry
  // ═══════════════════════════════════════════════════════════════

  // ── Identity ────────────────────────────────────────────────────

  /** Unique model identifier. Format: `{access_technology}::{serving_provider}::{publisher}::{snapshot}`. Same as `model_name`. */
  id: string;

  /** Always "eloquent_registry" on managed models. Filter on this to separate curated registry models from wildcard-routed passthrough models. */
  managed_by: string;

  /** Catalog / friendly name for this route. Example: "gpt-4o-mini", "inception/mercury-2". */
  model_alias_id: string;

  /** Underlying versioned endpoint the provider serves. Example: "gpt-4o-2024-11-20". */
  snapshot_model_id: string;

  /** How the model is accessed; first segment of `id`. Example: "direct_openai", "openrouter". */
  access_technology_id: string;

  /** Who serves inference; second segment of `id`. Example: "openai", "together", "openrouter". */
  serving_provider_id: string;

  /** Organization that created the model. Example: "openai". */
  publisher_id: string;

  /** Groups related snapshots and aliases (underscores). Example: "gpt_4o". */
  model_family_id: string;

  /** Capability combination this entry represents. Always "base" for the primary entry. */
  capability_profile_id: string;

  /** Key in `litellm_settings` where this schema definition is stored. Example: "model_info_schema". */
  schema_setting_name: string;

  /** Provider-agnostic canonical name shared across providers. Example: "gpt-4o-2024-11-20". */
  canonical_snapshot_name: string;

  /** Manual-facing architecture id classifying the model's neural architecture. Example: "dense_transformer". */
  architecture_group_id?: string;

  /** Primary intended use by precedence: image generation, domain, code, then generalist. */
  primary_usecase_id: "generalist" | "code" | "domain" | "image_generation";

  /** Primary quality/cost positioning tier. */
  quality_tier_id: "frontier" | "efficient" | "standard";

  /** Primary input/output modality by precedence: image output, vision input, then text. */
  primary_modality_id: "text" | "vision_input" | "image_output";

  /** Model weight availability. */
  license_id: "open_weight" | "proprietary";

  /** Space-separated hierarchical `category.tag_name` tags. Example: "arch.dense_transformer context.long license.proprietary provider.openai quality.frontier route.direct usecase.generalist". */
  tags: string;

  // ── Capability Modes ─────────────────────────────────────────────

  /** How tool/function calling is supported. "native" = accepts tools/tool_choice and returns tool_calls; "none" = unsupported. */
  tools_mode_id: "native" | "none";

  /** How chain-of-thought reasoning is supported. "always" = reasoning models (o1/o3/etc., use max_completion_tokens + reasoning_effort); "optional" = opt-in; "none" = unsupported. */
  reasoning_mode_id: "always" | "optional" | "none";

  /** How web search is supported. "always" = search-first (e.g. Perplexity sonar); "optional" = via web_search param; "none" = unsupported. */
  search_mode_id: "always" | "optional" | "none";

  // ── Catalog Capabilities ──────────────────────────────────────────
  // Always present on managed models — derived from the matching *_mode_id
  // when the provider catalog has no explicit value.

  /** Whether the model supports tool/function calling. Derived from `tools_mode_id` when catalog data absent. */
  supports_function_calling: boolean;

  /** Whether the model supports chain-of-thought reasoning. Derived from `reasoning_mode_id` when catalog data absent. */
  supports_reasoning: boolean;

  /** Whether the model supports live web search. Derived from `search_mode_id` when catalog data absent. */
  supports_web_search: boolean;

  // ── Context Window ────────────────────────────────────────────────

  /** Maximum input context window in tokens. Example: 128000. */
  max_input_tokens?: number;

  /** Maximum output tokens per response. Example: 16384. */
  max_output_tokens?: number;

  // ── Pricing ───────────────────────────────────────────────────────

  /** Cost in USD per input token. Example: 2.5e-06 ($2.50/1M tokens). */
  input_cost_per_token?: number;

  /** Cost in USD per output token. Example: 1e-05 ($10.00/1M tokens). */
  output_cost_per_token?: number;

  // ── Performance ───────────────────────────────────────────────────

  /** Median end-to-end response latency in ms. Example: 1200. */
  median_latency_ms?: number;

  /** Median time-to-first-byte in ms (streaming). 0 if instant. */
  median_ttfb_ms?: number;

  /** ISO 8601 timestamp of last onboarding probe. */
  onboarded_at?: string;

  // ── Artificial Analysis Reference Data ───────────────────────────
  // Third-party AA Intelligence Index leaderboard data (er discover enrich-aa).

  /** Whether AA reference data has been collected. Always present on managed models. */
  reference_score_status: "measured" | "unmeasured" | "not_applicable";

  /** AA Intelligence Index composite score. Higher is better. Example: 78.5. */
  reference_intelligence_score?: number;

  /** AA blended price per 1M tokens (3:1 input:output) in USD. Example: 3.75. */
  reference_blended_price?: number;

  /** AA median output speed in tokens per second. Example: 125.3. */
  reference_tokens_per_second?: number;

  /** AA median time to first chunk in seconds. Example: 0.42. */
  reference_time_to_first_chunk_in_seconds?: number;

  // ── Lifecycle ─────────────────────────────────────────────────────

  /** ISO date (YYYY-MM-DD) of original publisher release. Absent when unresolvable. */
  released_at?: string;

  /** ISO date (YYYY-MM-DD) of officially announced API retirement. Absent for active models. */
  scheduled_retirement_at?: string;

  /** ISO date (YYYY-MM-DD) when the model was deprecated/decommissioned. Present only for inactive models. */
  deprecated_at?: string;

  // ── Architecture and Training ─────────────────────────────────────

  /** Total parameter count in billions. Populated for open-weight models only. Example: 671.0. */
  total_params_b?: number;

  /** Active parameters per token in billions (MoE models). Null for dense/closed-weight. Example: 37.0. */
  active_params_b?: number;

  /** Confidence in the parameter counts. Absent when `total_params_b` is null. */
  params_provenance?: "publisher_disclosed" | "third_party_estimate" | "unknown";

  /** Primary post-training alignment technique. Absent when undisclosed. */
  alignment_method_id?:
    | "rlhf"
    | "constitutional_ai"
    | "dpo"
    | "grpo"
    | "hybrid"
    | "sft_only";

  /** Tokenizer family, for estimating token counts without provider calls. */
  tokenizer_family_id?:
    | "bpe_cl100k"
    | "bpe_o200k"
    | "bpe_claude"
    | "sentencepiece_gemma"
    | "bpe_llama3"
    | "sentencepiece_mistral"
    | "bpe_tekken"
    | "bpe_deepseek"
    | "bpe_qwen";

  // ═══════════════════════════════════════════════════════════════
  // LITELLM-NATIVE FIELDS — merged from LiteLLM's internal cost DB
  // ═══════════════════════════════════════════════════════════════
  // Present on direct-provider models that match LiteLLM's cost DB; absent
  // on marketplace routes (e.g. openrouter). All nullable. Additive — never
  // overwrites registry values on shared field names.

  // ── LiteLLM Internal ──────────────────────────────────────────────

  /** Whether this entry is persisted in LiteLLM's database (vs config-file-only). */
  db_model?: boolean;

  /** LiteLLM internal lookup key used to match against the cost DB. Usually the provider-specific model name. */
  key?: string;

  /** LiteLLM's internal provider identifier (maps to the provider class, e.g. "anthropic", "vertex_ai"). Differs from the registry's `serving_provider_id`. */
  litellm_provider?: string;

  /** LiteLLM mode classification. "chat" | "embedding" | "image_generation" | "audio_transcription" | "audio_speech" | "moderation". */
  mode?: string | null;

  /** LiteLLM's own max_tokens default from its cost DB. May differ from the registry's `max_output_tokens`. */
  max_tokens?: number | null;

  // ── Prompt Cache Pricing (LiteLLM cost DB) ────────────────────────

  /** Cost per token to create (write) a new prompt cache entry. */
  cache_creation_input_token_cost?: number | null;
  /** Cache creation cost for prompts exceeding 200k tokens. */
  cache_creation_input_token_cost_above_200k_tokens?: number | null;
  /** Cache creation cost for entries retained beyond 1 hour. */
  cache_creation_input_token_cost_above_1hr?: number | null;
  /** Cost per token to read from an existing prompt cache entry. */
  cache_read_input_token_cost?: number | null;
  /** Cache read cost for prompts exceeding 200k tokens. */
  cache_read_input_token_cost_above_200k_tokens?: number | null;
  /** Cache read cost for prompts exceeding 272k tokens. */
  cache_read_input_token_cost_above_272k_tokens?: number | null;
  /** Cache read cost under Flex Processing (discounted). */
  cache_read_input_token_cost_flex?: number | null;
  /** Cache read cost under Priority Processing (premium). */
  cache_read_input_token_cost_priority?: number | null;

  // ── Extended Input Pricing (LiteLLM cost DB) ──────────────────────

  /** Input cost per token under Flex Processing (discounted). */
  input_cost_per_token_flex?: number | null;
  /** Input cost per token under Priority Processing (premium). */
  input_cost_per_token_priority?: number | null;
  /** Input cost per token for Batch API requests. */
  input_cost_per_token_batches?: number | null;
  /** Input cost per token for context exceeding 128k tokens. */
  input_cost_per_token_above_128k_tokens?: number | null;
  /** Input cost per token for context exceeding 200k tokens. */
  input_cost_per_token_above_200k_tokens?: number | null;
  /** Input cost per token for context exceeding 272k tokens. */
  input_cost_per_token_above_272k_tokens?: number | null;
  /** Input cost per character. */
  input_cost_per_character?: number | null;
  /** Input cost per query/request (flat per-request pricing). */
  input_cost_per_query?: number | null;
  /** Input cost per second of audio/video. */
  input_cost_per_second?: number | null;
  /** Input cost per audio token. */
  input_cost_per_audio_token?: number | null;
  /** Input cost per second of audio input. */
  input_cost_per_audio_per_second?: number | null;
  /** Input cost per image (flat per-image). Example: 0.0011. */
  input_cost_per_image?: number | null;
  /** Input cost per image token. */
  input_cost_per_image_token?: number | null;
  /** Input cost per second of video input. */
  input_cost_per_video_per_second?: number | null;

  // ── Extended Output Pricing (LiteLLM cost DB) ─────────────────────

  /** Output cost per token under Flex Processing (discounted). */
  output_cost_per_token_flex?: number | null;
  /** Output cost per token under Priority Processing (premium). */
  output_cost_per_token_priority?: number | null;
  /** Output cost per token for Batch API requests. */
  output_cost_per_token_batches?: number | null;
  /** Output cost per token for context exceeding 128k tokens. */
  output_cost_per_token_above_128k_tokens?: number | null;
  /** Output cost per token for context exceeding 200k tokens. */
  output_cost_per_token_above_200k_tokens?: number | null;
  /** Output cost per token for context exceeding 272k tokens. */
  output_cost_per_token_above_272k_tokens?: number | null;
  /** Output cost per character. */
  output_cost_per_character?: number | null;
  /** Output cost per character for context above 128k tokens. */
  output_cost_per_character_above_128k_tokens?: number | null;
  /** Output cost per second (real-time streaming). */
  output_cost_per_second?: number | null;
  /** Output cost per audio token (TTS / audio generation). */
  output_cost_per_audio_token?: number | null;
  /** Output cost per generated image. Example: 0.134. */
  output_cost_per_image?: number | null;
  /** Output cost per image token. */
  output_cost_per_image_token?: number | null;
  /** Output cost per second of generated video. */
  output_cost_per_video_per_second?: number | null;
  /** Output cost per reasoning/thinking token (billed separately). Example: 4e-07. */
  output_cost_per_reasoning_token?: number | null;
  /** Dimensionality of output embedding vectors (embedding models). */
  output_vector_size?: number | null;

  // ── Specialized Pricing (LiteLLM cost DB) ─────────────────────────

  /** Cost per citation token (e.g. Perplexity). */
  citation_cost_per_token?: number | null;
  /** Cost per page for document annotation. */
  annotation_cost_per_page?: number | null;
  /** Cost per page for OCR processing. */
  ocr_cost_per_page?: number | null;
  /** Per-query search context pricing by size tier. Keys e.g. "search_context_size_high", values USD per query. */
  search_context_cost_per_query?: Record<string, number> | null;
  /** Complex tiered pricing structure (provider-specific format). */
  tiered_pricing?: Record<string, unknown> | null;

  // ── Extended Capabilities (LiteLLM) ───────────────────────────────

  /** Whether the model accepts image inputs (vision-language models). */
  supports_vision?: boolean | null;
  /** Whether the model supports the `tool_choice` parameter. */
  supports_tool_choice?: boolean | null;
  /** Whether the model supports assistant prefill (primarily Anthropic). */
  supports_assistant_prefill?: boolean | null;
  /** Whether the model supports prompt caching. See `cache_*` pricing fields. */
  supports_prompt_caching?: boolean | null;
  /** Whether the model accepts audio input. */
  supports_audio_input?: boolean | null;
  /** Whether the model can generate audio output. */
  supports_audio_output?: boolean | null;
  /** Whether the model can directly process PDF file inputs. */
  supports_pdf_input?: boolean | null;
  /** Whether the model accepts images as input for embedding generation. */
  supports_embedding_image_input?: boolean | null;
  /** Whether the model supports native SSE streaming. */
  supports_native_streaming?: boolean | null;
  /** Whether the model supports structured output via JSON schema / response_format. */
  supports_response_schema?: boolean | null;
  /** Whether the model supports system messages. */
  supports_system_messages?: boolean | null;
  /** Whether the model supports fetching/processing content from URLs in the request. */
  supports_url_context?: boolean | null;
  /** Whether the model supports computer use / desktop interaction tools. */
  supports_computer_use?: boolean | null;
  /** Whether the model uses the `embed_content` API format (Google Vertex AI embeddings). */
  uses_embed_content?: boolean | null;

  // ── Rate Limits (LiteLLM) ─────────────────────────────────────────

  /** Tokens per minute from LiteLLM's cost DB. Registry-configured overrides live in `litellm_params`. */
  tpm?: number | null;
  /** Requests per minute from LiteLLM's cost DB. Registry-configured overrides live in `litellm_params`. */
  rpm?: number | null;

  // ── Other LiteLLM Fields ──────────────────────────────────────────

  /** Exhaustive list of OpenAI-compatible params this model accepts (for validation / param stripping). */
  supported_openai_params?: string[] | null;
  /** Provider-specific configuration overrides (e.g. regional pricing multipliers). Example (Anthropic): {"us": 1.1, "fast": 6.0}. */
  provider_specific_entry?: Record<string, unknown> | null;

  /** Allow forward-compatible extra fields not yet modeled above. */
  [key: string]: unknown;
}

/**
 * A single model entry from `GET /model/info`.
 */
export interface LiteLLMModelEntry {
  model_name: string;
  litellm_params: {
    model: string;
    [key: string]: unknown;
  };
  model_info: ModelInfo;
}

/**
 * Response shape from `GET /model/info`.
 */
export interface ModelInfoResponse {
  data: LiteLLMModelEntry[];
}
