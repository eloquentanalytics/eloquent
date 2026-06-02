import type {
  ModelInfo,
  LiteLLMModelEntry,
  ModelInfoResponse,
} from "./types.js";

export interface LiteLLMClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export interface ModelFilter {
  /** Exclude wildcard routes like `openrouter/*` (default: true) */
  excludeWildcards?: boolean;
  /** Only include models that have at least one populated metadata field (default: false) */
  requireMetadata?: boolean;
  /** Only include models managed by the Eloquent Registry (managed_by === "eloquent_registry") */
  managedOnly?: boolean;
}

/**
 * Client for retrieving typed model metadata from a LiteLLM proxy.
 *
 * Fetches `GET /model/info` and provides typed access to model_info records.
 */
export class LiteLLMClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: LiteLLMClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.apiKey = opts.apiKey;
    this.fetchFn = opts.fetchImpl ?? fetch;
  }

  /**
   * Fetch all model entries from the proxy.
   */
  async fetchModels(): Promise<LiteLLMModelEntry[]> {
    const res = await this.fetchFn(`${this.baseUrl}/model/info`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });

    if (!res.ok) {
      throw new Error(
        `LiteLLM /model/info failed: ${res.status} ${res.statusText}`,
      );
    }

    const body = (await res.json()) as ModelInfoResponse;
    return body.data;
  }

  /**
   * Fetch models with optional filtering.
   *
   * By default excludes wildcard routes (e.g. `openrouter/*`).
   * Set `requireMetadata: true` to also exclude models with no
   * populated capability, pricing, or context window fields.
   */
  async fetchDetailedModels(
    filter: ModelFilter = {},
  ): Promise<LiteLLMModelEntry[]> {
    const {
      excludeWildcards = true,
      requireMetadata = false,
      managedOnly = false,
    } = filter;

    let models = await this.fetchModels();

    if (excludeWildcards) {
      models = models.filter((m) => !m.model_name.includes("/*"));
    }

    if (managedOnly) {
      models = models.filter(
        (m) => m.model_info.managed_by === "eloquent_registry",
      );
    }

    if (requireMetadata) {
      models = models.filter((m) => hasMetadata(m.model_info));
    }

    return models;
  }

  /**
   * Fetch a single model's metadata by name.
   * Returns null if the model is not found.
   */
  async getModelInfo(modelName: string): Promise<ModelInfo | null> {
    const models = await this.fetchModels();
    const entry = models.find((m) => m.model_name === modelName);
    return entry?.model_info ?? null;
  }

  /**
   * Fetch all models and return a Map keyed by model_name.
   * Applies the same filters as `fetchDetailedModels`.
   */
  async getModelInfoMap(
    filter: ModelFilter = {},
  ): Promise<Map<string, ModelInfo>> {
    const models = await this.fetchDetailedModels(filter);
    const map = new Map<string, ModelInfo>();
    for (const entry of models) {
      map.set(entry.model_name, entry.model_info);
    }
    return map;
  }

  /**
   * Fetch the model_info schema from the proxy's litellm_settings.
   *
   * Calls `GET /model/info/schema?setting_name=<settingName>` — an endpoint
   * added to the LiteLLM proxy specifically to expose the schema stored under
   * `litellm_settings.<settingName>` (commit 79cbfdb, repo eloquentanalytics/litellm-proxy).
   *
   * Returns the raw stored value (typically a TypeScript interface string), or
   * null if the key is not configured (404) or the request fails.
   */
  async fetchSchema(
    settingName = "model_info_schema",
  ): Promise<unknown> {
    const url = `${this.baseUrl}/model/info/schema?setting_name=${encodeURIComponent(settingName)}`;
    const res = await this.fetchFn(url, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });

    if (!res.ok) return null;

    const body = (await res.json()) as { setting_name: string; schema: unknown };
    return body.schema ?? null;
  }
}

/** A model "has metadata" if at least one capability, pricing, or context field is populated. */
function hasMetadata(info: ModelInfo): boolean {
  return (
    info.supports_function_calling != null ||
    info.supports_reasoning != null ||
    info.supports_web_search != null ||
    info.max_input_tokens != null ||
    info.input_cost_per_token != null
  );
}
