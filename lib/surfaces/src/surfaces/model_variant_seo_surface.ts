/**
 * Reference: eloquentpoll src/surfaces/model_variant_seo_surface.ts
 * Ported to eloquentsurfaces patterns: framework-neutral SurfaceRegistration,
 * collectTools() replaces LiteLLM proxy fetch, ToolDescriptor replaces
 * LiteLLM variant records, ctx.html/ctx.json replace pageShell/htmlResponse,
 * and the surface is exported as a named const rather than registered as a
 * side-effect.
 *
 * standard_refs: SEO / HTML (WHATWG Living Standard), OpenAPI 3.x
 */

import { createHash } from "crypto";
import { collectTools } from "../registry.js";
import type { SurfaceRegistration, ToolDescriptor } from "../types.js";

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
  if (
    typeof input !== "number" ||
    typeof output !== "number" ||
    typeof maxTokens !== "number"
  )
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

// ─── Tool-to-variant adapter ───

/**
 * Convert a registered ToolDescriptor into the variant record shape used by
 * the SEO helpers. The tool name becomes the stable id; the description and
 * annotations are carried in raw for the detail page.
 */
function toolToVariant(tool: ToolDescriptor): Record<string, unknown> {
  return {
    id: tool.name,
    model_name: tool.name,
    description: tool.description,
    readOnlyHint: tool.annotations?.readOnlyHint ?? null,
    destructiveHint: tool.annotations?.destructiveHint ?? null,
    idempotentHint: tool.annotations?.idempotentHint ?? null,
    openWorldHint: tool.annotations?.openWorldHint ?? null,
  };
}

function collectVariants(): Record<string, unknown>[] {
  return collectTools().map(toolToVariant);
}

// ─── Page renderers ───

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderModelsIndex(rows: SeoRow[], serviceName: string): string {
  const cards = rows
    .map(
      (r) =>
        `<a href="/models/${escapeHtml(r.slug)}" class="block p-4 border rounded hover:bg-slate-50">${escapeHtml(r.displayName)}</a>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tools - ${escapeHtml(serviceName)}</title>
<meta name="description" content="Browse all tool variants available for invocation.">
<link rel="canonical" href="/models">
<style>
body{font-family:system-ui,sans-serif;max-width:960px;margin:0 auto;padding:1rem}
a{color:#0366d6;text-decoration:none}.block{display:block}.p-4{padding:1rem}.border{border:1px solid #e0e0e0}.rounded{border-radius:4px}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(220px,1fr))}.mt-8{margin-top:2rem}
h1{font-size:1.6rem;margin-bottom:1rem}
</style>
</head>
<body>
<main class="flex-grow w-full max-w-7xl mx-auto px-4 py-12">
  <h1 class="text-4xl font-serif">Tool Variants</h1>
  <div class="variant-seo-index mt-8 grid gap-4" data-testid="variant-index">
    ${cards}
  </div>
</main>
</body>
</html>`;
}

function renderVariantDetail(row: SeoRow, similar: SeoRow[], serviceName: string): string {
  const meta = Object.entries(row.raw)
    .map(
      ([k, v]) =>
        `<dt class="font-mono text-sm">${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`,
    )
    .join("\n");

  const simCards = similar
    .map(
      (s) =>
        `<a href="/models/${escapeHtml(s.slug)}" class="block p-2 border rounded text-sm">${escapeHtml(s.displayName)}</a>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(row.displayName)} - ${escapeHtml(serviceName)}</title>
<meta name="description" content="Tool variant detail: ${escapeHtml(row.displayName)}">
<link rel="canonical" href="/models/${escapeHtml(row.slug)}">
<style>
body{font-family:system-ui,sans-serif;max-width:960px;margin:0 auto;padding:1rem}
a{color:#0366d6;text-decoration:none}.block{display:block}.p-2{padding:.5rem}
.border{border:1px solid #e0e0e0}.rounded{border-radius:4px}.text-sm{font-size:.875rem}
.grid{display:grid;gap:.5rem}.gap-2{gap:.5rem}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:1.5rem}
dl{margin:.5rem 0}dt{font-family:monospace;font-weight:600;margin-top:.5rem}dd{margin:0 0 .25rem 1rem}
</style>
</head>
<body>
<main class="flex-grow w-full max-w-7xl mx-auto px-4 py-12" data-variant-detail="${escapeHtml(row.slug)}">
  <h1 class="text-4xl font-serif">${escapeHtml(row.displayName)}</h1>
  <section>
    <h2>Registry metadata</h2>
    <dl>${meta}</dl>
  </section>
  <section>
    <h2>Similar variants</h2>
    <div class="grid gap-2">${simCards}</div>
  </section>
</main>
</body>
</html>`;
}

// ─── Surface registration ───

export const modelVariantSeoSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "model_variant_seo_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description:
      "Machine-readable tool variant registry derived from registered tools with SEO-friendly HTML pages",
    user_story:
      "As an agent, I GET /api/models to enumerate all available tool variants with name, description, and capability metadata in a stable JSON envelope.",
    artifacts: ["GET /models", "GET /api/models"],
    detection_rule: "GET request to /api/models or /models",
    standard_refs: ["SEO / HTML (WHATWG Living Standard)", "OpenAPI 3.x"],
  },
  openapi: {
    "/api/models": {
      get: {
        operationId: "getModels",
        summary: "List tool variants",
        description:
          "Tool variant registry derived from registered tools. Returns all available tool variants with name, description, and capability metadata.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "Tool variant registry",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    count: { type: "integer" },
                    variants: { type: "array", items: { type: "object" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/models", (ctx) => {
      const variants = collectVariants();
      const rows = buildVariantSeoRows(variants);
      const html = renderModelsIndex(rows, config.serviceName);
      ctx.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=60");
      return ctx.html(html);
    });

    router.get("/models/:slug", (ctx) => {
      const slug = ctx.path.split("/models/")[1] ?? "";
      const variants = collectVariants();
      const rows = buildVariantSeoRows(variants);
      const idx = variantSeoIndex(rows);
      const row = idx.get(slug);
      if (!row) {
        return ctx.json({ error: "Variant not found" }, 404);
      }
      const similar = similarVariants(slug, rows, 5);
      const html = renderVariantDetail(row, similar, config.serviceName);
      ctx.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=60");
      return ctx.html(html);
    });

    router.get("/api/models", (ctx) => {
      const variants = collectVariants();
      return ctx.json({
        count: variants.length,
        variants,
      });
    });
  },
};
