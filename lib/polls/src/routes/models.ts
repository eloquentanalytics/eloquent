import { Hono } from "hono";
import { config } from "../config.js";
import {
  buildVariantsSearchParams,
  parseRegistryVariantCount,
  parseRegistryModelCount,
  inferModelCountFromVariants,
} from "../lib/litellm-registry-cache.js";
import {
  PRESET_GROUPS,
  applyCriteria,
  discoverTags,
  parsePresetToCriteria,
} from "../lib/dial/presets.js";
import { fetchModelRegistry, deduplicateModels } from "../lib/model-registry.js";

const models = new Hono();

const CACHE_TTL_MS = 3600_000; // 1 hour

// In-memory cache for /api/models LiteLLM proxy responses (keyed by query string)
interface VariantsCacheEntry {
  response: unknown;
  expiresAt: number;
}
const variantsCache = new Map<string, VariantsCacheEntry>();

models.get("/api/models", async (c) => {
  if (!config.LITELLM_BASE_URL) {
    return c.json({ error: "LITELLM_BASE_URL not configured" }, 503);
  }

  // Build proxy URL with whitelisted params
  const params: Record<string, string | undefined> = {};
  for (const key of ["org", "country", "available_only", "limit"]) {
    params[key] = c.req.query(key);
  }
  const sp = buildVariantsSearchParams(params);
  const queryStr = sp.toString();
  const cacheKey = queryStr || "__default__";

  // Check in-memory cache
  const cached = variantsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return c.json(cached.response);
  }

  const baseUrl = `${config.LITELLM_BASE_URL}/registry/variants`;
  const url = queryStr ? `${baseUrl}?${queryStr}` : baseUrl;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    return c.json({ error: "Failed to fetch model registry" }, 502);
  }

  const data = await res.json();
  const variants = Array.isArray(data.variants) ? data.variants : [];
  const count = parseRegistryVariantCount(data, variants.length);
  let model_count = parseRegistryModelCount(data);
  if (model_count === null) {
    model_count = inferModelCountFromVariants(variants, count);
  }

  // Curated registry count (tagged models actually usable in polls)
  let registry_model_count: number | null = null;
  try {
    const registry = await fetchModelRegistry();
    registry_model_count = deduplicateModels(registry).length;
  } catch {
    // Non-fatal — landing page falls back to model_count
  }

  const now = new Date();

  const response = {
    fetched_at: now.toISOString(),
    cache_expires_at: new Date(now.getTime() + CACHE_TTL_MS).toISOString(),
    model_count,
    registry_model_count,
    count,
    variants,
  };

  // Store in cache
  variantsCache.set(cacheKey, { response, expiresAt: now.getTime() + CACHE_TTL_MS });

  return c.json(response);
});

// GET /api/presets — named preset groups, discovered tags, and model counts
models.get("/api/presets", async (c) => {
  try {
    const registry = await fetchModelRegistry();

    const groups: Record<
      string,
      { description: string; model_count: number }
    > = {};
    for (const [name, group] of Object.entries(PRESET_GROUPS)) {
      const count = applyCriteria(registry, group.criteria).length;
      groups[name] = { description: group.description, model_count: count };
    }

    const tagCategories = await discoverTags();

    return c.json({ groups, tag_categories: tagCategories });
  } catch {
    // Registry unavailable — return static group metadata only
    const groups: Record<
      string,
      { description: string; model_count: number }
    > = {};
    for (const [name, group] of Object.entries(PRESET_GROUPS)) {
      groups[name] = { description: group.description, model_count: 0 };
    }
    return c.json({ groups, tag_categories: {} });
  }
});

// GET /api/presets/:name — resolve a specific preset and list its models
models.get("/api/presets/:name", async (c) => {
  const name = c.req.param("name");
  try {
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
      return c.json({ error: `Invalid preset: "${name}"` }, 400);
    }

    const registry = await fetchModelRegistry();
    const selected = applyCriteria(registry, criteria);

    const namedGroup = PRESET_GROUPS[name];

    return c.json({
      preset: name,
      description: namedGroup?.description ?? `Models matching: ${name}`,
      criteria,
      model_count: selected.length,
      models: selected.map((m) => ({
        id: m.id,
        alias: m.model_alias_id,
        publisher: m.publisher_id,
        tags: m.tags || null,
      })),
    });
  } catch {
    return c.json({ error: "Failed to resolve preset" }, 502);
  }
});

// GET /api/registry — full proxy model catalog, public, no auth
models.get("/api/registry", async (c) => {
  try {
    const registry = await fetchModelRegistry();
    return c.json({
      count: registry.length,
      models: registry.map((m) => ({
        id: m.id,
        publisher: m.publisher_id,
        alias: m.model_alias_id,
        tags: m.tags || null,
        max_input_tokens: m.max_input_tokens,
        max_output_tokens: m.max_output_tokens,
        input_cost_per_token: m.input_cost_per_token,
        output_cost_per_token: m.output_cost_per_token,
      })),
    });
  } catch (e) {
    return c.json({ error: "Failed to fetch model registry" }, 502);
  }
});

export { models };
