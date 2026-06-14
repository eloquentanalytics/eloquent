import type { Hono } from "hono";
import { createHash } from "crypto";
import type { HonoSurfaceRegistration } from "./registry.js";
import { pageShell, htmlResponse } from "../lib/html-shell.js";
import { config } from "../config.js";
import {
  parseRegistryVariantCount,
  parseRegistryModelCount,
  inferModelCountFromVariants,
} from "../lib/litellm-registry-cache.js";

// ─── Helper exports (tested directly) ───

export function slugifySegment(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "variant";
}

export function variantStableId(v: Record<string, unknown>): string {
  if (v.id) return `id:${v.id}`;
  if (v.model_name) return `model_name:${v.model_name}`;
  return `unknown:${JSON.stringify(v).slice(0, 40)}`;
}

export function variantSlug(v: Record<string, unknown>): string {
  const stableId = variantStableId(v);
  const hash = createHash("sha256").update(stableId).digest("hex").slice(0, 8);
  const name = slugifySegment(String(v.model_name || v.id || "variant"));
  return `${name}-${hash}`;
}

export function variantDisplayName(v: Record<string, unknown>): string {
  if (v.model_name) return String(v.model_name);
  return "Unnamed variant";
}

export function variantFeatureVector(v: Record<string, unknown>): number[] | null {
  const input = v.input_cost_per_token;
  const output = v.output_cost_per_token;
  const maxTokens = v.max_tokens;
  if (typeof input !== "number" || typeof output !== "number" || typeof maxTokens !== "number")
    return null;
  return [input, output, maxTokens];
}

export interface SeoRow {
  slug: string;
  displayName: string;
  stableId: string;
  raw: Record<string, unknown>;
  featureVector: number[] | null;
}

export function buildVariantSeoRows(variants: Record<string, unknown>[]): SeoRow[] {
  return variants.map((v) => ({
    slug: variantSlug(v),
    displayName: variantDisplayName(v),
    stableId: variantStableId(v),
    raw: v,
    featureVector: variantFeatureVector(v),
  }));
}

export function variantSeoIndex(rows: SeoRow[]): Map<string, SeoRow> {
  const idx = new Map<string, SeoRow>();
  for (const r of rows) {
    if (!idx.has(r.slug)) idx.set(r.slug, r);
  }
  return idx;
}

function euclideanDist(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function similarVariants(slug: string, rows: SeoRow[], limit: number): SeoRow[] {
  const target = rows.find((r) => r.slug === slug);
  if (!target) return [];

  const others = rows.filter((r) => r.slug !== slug);
  const vec = target.featureVector;
  if (!vec) return others.slice(0, limit);

  return others
    .map((r) => ({
      row: r,
      dist: r.featureVector ? euclideanDist(vec, r.featureVector) : Infinity,
    }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, limit)
    .map((x) => x.row);
}

// ─── Variant fetching ───

async function fetchVariants(): Promise<{
  variants: Record<string, unknown>[];
  count: number;
  model_count: number | null;
}> {
  if (!config.LITELLM_BASE_URL) return { variants: [], count: 0, model_count: null };
  try {
    const res = await fetch(`${config.LITELLM_BASE_URL}/registry/variants`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { variants: [], count: 0, model_count: null };
    const data = await res.json();
    const variants = Array.isArray(data.variants) ? data.variants : [];
    const count = parseRegistryVariantCount(data, variants.length);
    let model_count = parseRegistryModelCount(data);
    if (model_count === null) {
      model_count = inferModelCountFromVariants(variants, count);
    }
    return { variants, count, model_count };
  } catch {
    return { variants: [], count: 0, model_count: null };
  }
}

// ─── Page renderers ───

function renderModelsIndex(rows: SeoRow[]): string {
  const cards = rows
    .map(
      (r) =>
        `<a href="/models/${r.slug}" class="block p-4 border rounded hover:bg-slate-50">${r.displayName}</a>`,
    )
    .join("\n");

  return pageShell({
    title: "Models - Eloquent Poll",
    description: "Browse all model variants available for polling.",
    canonicalPath: "/models",
    body: `
    <main class="flex-grow w-full max-w-7xl mx-auto px-4 py-12">
      <h1 class="text-4xl font-serif">Model Variants</h1>
      <div class="variant-seo-index mt-8 grid gap-4" data-testid="variant-index">
        ${cards}
      </div>
    </main>`,
  });
}

function renderVariantDetail(row: SeoRow, similar: SeoRow[]): string {
  const meta = Object.entries(row.raw)
    .map(([k, v]) => `<dt class="font-mono text-sm">${k}</dt><dd>${String(v)}</dd>`)
    .join("\n");

  const simCards = similar
    .map(
      (s) =>
        `<a href="/models/${s.slug}" class="block p-2 border rounded text-sm">${s.displayName}</a>`,
    )
    .join("\n");

  return pageShell({
    title: `${row.displayName} - Eloquent Poll`,
    description: `Model variant detail: ${row.displayName}`,
    canonicalPath: `/models/${row.slug}`,
    body: `
    <main class="flex-grow w-full max-w-7xl mx-auto px-4 py-12" data-variant-detail="${row.slug}">
      <h1 class="text-4xl font-serif">${row.displayName}</h1>
      <section>
        <h2>Registry metadata</h2>
        <dl>${meta}</dl>
      </section>
      <section>
        <h2>Similar variants</h2>
        <div class="grid gap-2">${simCards}</div>
      </section>
    </main>`,
  });
}

// ─── Surface registration ───

export const modelVariantSeoSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "model_variant_seo_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description:
      "Machine-readable model variant registry proxied from LiteLLM with cache envelope and SEO-friendly HTML pages",
    user_story:
      "As an agent, I GET /api/models to enumerate all available LLM variants with provider, pricing, and capability metadata in a stable JSON envelope with cache timestamps.",
    artifacts: ["GET /models", "GET /api/models"],
    detection_rule: "GET request to /api/models or /models",
  },
  openapi: {
    "/api/models": {
      get: {
        operationId: "getModels",
        summary: "List model variants",
        description:
          "Proxied LiteLLM model registry with cache envelope. Returns all available model variants with provider, pricing, and capability metadata. Cached for 1 hour.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "Model variant registry with cache metadata",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    fetched_at: { type: "string", format: "date-time" },
                    cache_expires_at: { type: "string", format: "date-time" },
                    count: { type: "integer" },
                    model_count: { type: "integer", nullable: true },
                    variants: { type: "array", items: { type: "object" } },
                  },
                },
              },
            },
          },
          "503": { description: "LITELLM_BASE_URL not configured" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/models", async () => {
      const { variants } = await fetchVariants();
      const rows = buildVariantSeoRows(variants);
      const html = renderModelsIndex(rows);
      return htmlResponse(html, 200, {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=60",
      });
    });

    app.get("/models/:slug", async (c) => {
      const slug = c.req.param("slug");
      const { variants } = await fetchVariants();
      const rows = buildVariantSeoRows(variants);
      const idx = variantSeoIndex(rows);
      const row = idx.get(slug);
      if (!row) {
        return c.json({ error: "Variant not found" }, 404);
      }
      const similar = similarVariants(slug, rows, 5);
      const html = renderVariantDetail(row, similar);
      return htmlResponse(html, 200, {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=60",
      });
    });
  },
};