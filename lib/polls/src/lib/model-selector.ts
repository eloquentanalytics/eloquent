import {
  fetchModelRegistry,
  getArchitectureDiverseModels,
  deduplicateModels,
  type ModelInfo,
} from "./model-registry.js";
import { submitAndAwaitChatCompletion } from "./eloquent-queue-client.js";

/**
 * Model selection criteria returned by the LLM selector.
 * Maps to fields in the model registry metadata.
 */
export interface SelectionCriteria {
  /** Required tags in category.name format (e.g., ["usecase.generalist", "quality.frontier"]) */
  tags?: string[];

  /** Request one model per architecture group for diversity */
  architectureDiversity?: boolean;

  /** Maximum cost per million input tokens */
  maxInputCostPerMillion?: number;

  /** Maximum cost per million output tokens */
  maxOutputCostPerMillion?: number;

  /** Minimum context window size (input tokens) */
  minContextTokens?: number;

  /** Require specific publisher(s) */
  publishers?: string[];

  /** Exclude specific publishers */
  excludePublishers?: string[];

  /** Maximum median latency in milliseconds */
  maxLatencyMs?: number;

  /** Prefer models with lower cost (sort by cost ascending) */
  preferCheap?: boolean;

  /** Prefer models with lower latency (sort by latency ascending) */
  preferFast?: boolean;

  /** Prefer models with larger context windows (sort by context descending) */
  preferLargeContext?: boolean;

  /** Maximum number of models to return */
  limit?: number;
}

/**
 * Default balanced preset for fallback.
 * Mix of architectures with generalist tag.
 */
const DEFAULT_BALANCED_CRITERIA: SelectionCriteria = {
  tags: ["usecase.generalist"],
  architectureDiversity: true,
  maxInputCostPerMillion: 10.0,  // $10/M tokens max
  limit: 12,
};

/**
 * Selector LLM model ID.
 * Use a fast, cheap model for selection (gpt-4.1-nano).
 */
const SELECTOR_MODEL_ID = "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14";

/**
 * Tool definition for the selector LLM.
 */
const SELECT_MODELS_TOOL = {
  type: "function" as const,
  function: {
    name: "select_models",
    description:
      "Return model selection criteria based on the poll question and user preferences.",
    parameters: {
      type: "object",
      properties: {
        tags: {
          type: "array",
          items: { type: "string" },
          description:
            "Required tags (dot-notation): usecase.generalist, usecase.code, usecase.domain, quality.frontier, quality.efficient, modality.multimodal, modality.image_gen, context.long, license.open_weight, pricing.budget, pricing.free, speed.ultra (and other speed.* tiers from the registry)",
        },
        architectureDiversity: {
          type: "boolean",
          description:
            "If true, select one model per architecture group (ADG-01, ADG-04, ADG-08, etc.) for diverse perspectives",
        },
        maxInputCostPerMillion: {
          type: "number",
          description: "Maximum input cost per million tokens (e.g., 1.0 for $1/M)",
        },
        maxOutputCostPerMillion: {
          type: "number",
          description:
            "Maximum output cost per million tokens (e.g., 5.0 for $5/M)",
        },
        minContextTokens: {
          type: "number",
          description: "Minimum context window size in tokens (e.g., 128000 for 128k)",
        },
        publishers: {
          type: "array",
          items: { type: "string" },
          description:
            "Require specific publishers (e.g., ['anthropic', 'openai']). Omit to allow all.",
        },
        excludePublishers: {
          type: "array",
          items: { type: "string" },
          description:
            "Exclude specific publishers (e.g., ['deepseek']). Omit to allow all.",
        },
        maxLatencyMs: {
          type: "number",
          description:
            "Maximum median latency in milliseconds (e.g., 2000 for 2s max)",
        },
        preferCheap: {
          type: "boolean",
          description:
            "If true, sort results by cost ascending (cheapest first)",
        },
        preferFast: {
          type: "boolean",
          description:
            "If true, sort results by latency ascending (fastest first)",
        },
        preferLargeContext: {
          type: "boolean",
          description:
            "If true, sort results by context window descending (largest first)",
        },
        limit: {
          type: "number",
          description: "Maximum number of models to return (default 10-15)",
        },
      },
      required: [],
    },
  },
};

/**
 * Apply selection criteria to filter and sort models.
 *
 * @param models - All available models
 * @param criteria - Selection criteria
 * @returns Filtered and sorted model list
 */
function applySelectionCriteria(
  models: ModelInfo[],
  criteria: SelectionCriteria
): ModelInfo[] {
  let filtered = models;

  // Filter by tags
  if (criteria.tags && criteria.tags.length > 0) {
    filtered = filtered.filter((m) => {
      const modelTags = (m.tags ?? "").split(" ");
      return criteria.tags!.every((tag) => modelTags.includes(tag));
    });
  }

  // Filter by publishers
  if (criteria.publishers && criteria.publishers.length > 0) {
    filtered = filtered.filter((m) =>
      criteria.publishers!.includes(m.publisher_id)
    );
  }

  // Exclude publishers
  if (criteria.excludePublishers && criteria.excludePublishers.length > 0) {
    filtered = filtered.filter(
      (m) => !criteria.excludePublishers!.includes(m.publisher_id)
    );
  }

  // Filter by cost
  if (criteria.maxInputCostPerMillion !== undefined) {
    const maxCost = criteria.maxInputCostPerMillion / 1_000_000;
    filtered = filtered.filter(
      (m) => m.input_cost_per_token != null && m.input_cost_per_token <= maxCost
    );
  }

  if (criteria.maxOutputCostPerMillion !== undefined) {
    const maxCost = criteria.maxOutputCostPerMillion / 1_000_000;
    filtered = filtered.filter(
      (m) =>
        m.output_cost_per_token != null && m.output_cost_per_token <= maxCost
    );
  }

  // Filter by context size
  if (criteria.minContextTokens !== undefined) {
    filtered = filtered.filter(
      (m) =>
        m.max_input_tokens != null &&
        m.max_input_tokens >= criteria.minContextTokens!
    );
  }

  // Filter by latency
  if (criteria.maxLatencyMs !== undefined) {
    filtered = filtered.filter(
      (m) =>
        m.median_latency_ms != null &&
        m.median_latency_ms <= criteria.maxLatencyMs!
    );
  }

  // Deduplicate (prefer cheapest routes to same model)
  filtered = deduplicateModels(filtered);

  // Apply sorting preferences
  if (criteria.preferCheap) {
    filtered.sort((a, b) => {
      const aCost = a.input_cost_per_token ?? Infinity;
      const bCost = b.input_cost_per_token ?? Infinity;
      return aCost - bCost;
    });
  } else if (criteria.preferFast) {
    filtered.sort((a, b) => {
      const aLatency = a.median_latency_ms ?? Infinity;
      const bLatency = b.median_latency_ms ?? Infinity;
      return aLatency - bLatency;
    });
  } else if (criteria.preferLargeContext) {
    filtered.sort((a, b) => {
      const aContext = a.max_input_tokens ?? 0;
      const bContext = b.max_input_tokens ?? 0;
      return bContext - aContext;
    });
  }

  // Apply limit
  const limit = criteria.limit ?? 12;
  return filtered.slice(0, limit);
}

/**
 * Use an LLM to select models for a poll based on the question and context.
 *
 * @param question - Poll question
 * @param options - Poll answer options
 * @param userHint - Optional user hint (e.g., "I need cheap models with long context")
 * @returns Array of model IDs to use for the poll
 */
export async function selectModelsForPoll(
  question: string,
  options: string[],
  userHint?: string
): Promise<string[]> {
  try {
    // Construct prompt for selector LLM
    const systemPrompt = `You are a model selection expert. Analyze the poll question and return optimal model selection criteria.

Available tags (category.name format):
Curated:
- usecase.generalist: General-purpose chat/assistant model
- usecase.code: Coding-specialized model
- usecase.domain: Domain-specialized model
- quality.frontier: Top-tier quality
- quality.efficient: Cost/speed optimized
- modality.multimodal: Native non-text modality (vision, audio)
- modality.image_gen: Image generation
- context.long: Context >= 128k tokens
- license.open_weight: Officially released weights

Auto-derived (also queryable):
- pricing.free: Both input and output cost are $0
- pricing.budget: Blended price < $1/M tokens
- speed.ultra, speed.fast, etc.: Median latency / TTFB tiers from the registry
- arch.dense_transformer, arch.moe, arch.retrieval, arch.hybrid_ssm, etc.
- provider.* (e.g., provider.openai, provider.anthropic)
- publisher.* (e.g., publisher.meta, publisher.google)
- route.direct, route.marketplace
- context.ultra: Context >= 1M tokens

Return selection criteria that best match the poll's needs. For most polls, use architectureDiversity: true to get diverse perspectives.`;

    const userPrompt = `Poll question: "${question}"
Options: ${options.map((o, i) => `${i + 1}. ${o}`).join("\n")}
${userHint ? `\nUser hint: ${userHint}` : ""}

Return model selection criteria for this poll. Consider:
- What domain/expertise is needed?
- Is cost or quality more important?
- Would architectural diversity improve results?
- Are there specific capabilities needed (multimodal, long context, etc.)?`;

    // Call selector LLM
    const response = await submitAndAwaitChatCompletion({
      model: SELECTOR_MODEL_ID,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      tools: [SELECT_MODELS_TOOL],
      tool_choice: "required",
      temperature: 0.7,
    });

    // Parse tool call
    const toolCall = response.choices[0]?.message?.tool_calls?.[0];
    if (!toolCall || toolCall.function.name !== "select_models") {
      console.warn(
        "[ModelSelector] LLM did not return select_models tool call, using default criteria"
      );
      return await selectWithCriteria(DEFAULT_BALANCED_CRITERIA);
    }

    const criteria = JSON.parse(toolCall.function.arguments) as SelectionCriteria;

    // Apply criteria and return model IDs
    return await selectWithCriteria(criteria);
  } catch (error) {
    console.error("[ModelSelector] Failed to select models with LLM:", error);
    console.warn("[ModelSelector] Falling back to default balanced preset");
    return await selectWithCriteria(DEFAULT_BALANCED_CRITERIA);
  }
}

/**
 * Select models using explicit criteria (no LLM involved).
 *
 * @param criteria - Selection criteria
 * @returns Array of model IDs
 */
export async function selectWithCriteria(
  criteria: SelectionCriteria
): Promise<string[]> {
  // Fetch full registry
  const allModels = await fetchModelRegistry();

  // Special case: architecture diversity
  if (criteria.architectureDiversity) {
    const diverseModels = await getArchitectureDiverseModels(criteria.tags);

    // Apply additional filters to diverse set
    let filtered = diverseModels;

    if (criteria.maxInputCostPerMillion !== undefined) {
      const maxCost = criteria.maxInputCostPerMillion / 1_000_000;
      filtered = filtered.filter(
        (m) =>
          m.input_cost_per_token != null && m.input_cost_per_token <= maxCost
      );
    }

    if (criteria.minContextTokens !== undefined) {
      filtered = filtered.filter(
        (m) =>
          m.max_input_tokens != null &&
          m.max_input_tokens >= criteria.minContextTokens!
      );
    }

    if (criteria.publishers && criteria.publishers.length > 0) {
      filtered = filtered.filter((m) =>
        criteria.publishers!.includes(m.publisher_id)
      );
    }

    if (criteria.excludePublishers && criteria.excludePublishers.length > 0) {
      filtered = filtered.filter(
        (m) => !criteria.excludePublishers!.includes(m.publisher_id)
      );
    }

    const limit = criteria.limit ?? 12;
    return filtered.slice(0, limit).map((m) => m.id);
  }

  // Normal filtering
  const selected = applySelectionCriteria(allModels, criteria);
  return selected.map((m) => m.id);
}

/**
 * Preset selection via tag queries.
 * Accepts named preset groups or raw tag query strings.
 * Resolves models from the registry and returns their IDs.
 */
export async function selectModelsForPreset(
  preset: string
): Promise<string[]> {
  const { getPreset } = await import("./dial/presets.js");
  const resolved = await getPreset(preset);
  return resolved.proposers.map((p) => p.modelId);
}
