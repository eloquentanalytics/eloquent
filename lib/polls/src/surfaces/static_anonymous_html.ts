import type { Hono } from "hono";
import { createHash } from "crypto";
import { listSurfaces } from "./registry.js";
import type { HonoSurfaceRegistration } from "./registry.js";
import { htmlResponse } from "../lib/html-shell.js";
import { SKILL_SLUG, NESTED_SKILL_MIRROR_PATHS } from "./user_home_mirror_skills.js";
import { fetchModelRegistry, deduplicateModels } from "../lib/model-registry.js";

// ─── Helper exports (tested directly) ───

const ACRONYMS = new Set(["mcp", "a2a", "seo", "html", "sdk", "api", "cli", "ui"]);

/** Convert a pattern_id like "mcp_tool_surface" → "MCP Tool Surface". */
export function patternIdToDisplayTitle(id: string): string {
  if (!id) return "";
  return id
    .split("_")
    .map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

const PROVIDERS: Record<string, { name: string; color: string }> = {
  anthropic: { name: "Anthropic", color: "orange" },
  openai: { name: "OpenAI", color: "green" },
  google: { name: "Google", color: "blue" },
  "meta-llama": { name: "Meta", color: "purple" },
  mistralai: { name: "Mistral", color: "sky" },
  cohere: { name: "Cohere", color: "rose" },
};

/** Classify a model ID like "anthropic/claude-3-opus" into provider info. */
export function getProviderInfo(modelId: string): { name: string; color: string } {
  if (!modelId) return { name: "Unknown", color: "gray" };
  const prefix = modelId.split("/")[0];
  return PROVIDERS[prefix] ?? { name: "Other", color: "gray" };
}

import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Get model stats from the already-cached model registry (no extra HTTP call). */
async function fetchModelRegistryStats(): Promise<{ variantCount: number; modelCount: number }> {
  try {
    const registry = await fetchModelRegistry();
    const deduped = deduplicateModels(registry);
    return {
      variantCount: registry.length,
      modelCount: deduped.length,
    };
  } catch {
    return { variantCount: 0, modelCount: 0 };
  }
}

function cacheHeaders(smaxage: number): Record<string, string> {
  return {
    "Cache-Control": `public, s-maxage=${smaxage}, stale-while-revalidate=60`,
    Vary: "Cookie",
  };
}

function withETag(html: string, headers: Record<string, string>): Record<string, string> {
  const hash = createHash("md5").update(html).digest("hex").slice(0, 16);
  return { ...headers, ETag: `W/"${hash}"` };
}

function renderLanding(isHuman: boolean, surfaceCount: number, stats: { variantCount: number; modelCount: number }): string {
  const filePath = resolve(__dirname, "..", "static", "index.html");
  let html = readFileSync(filePath, "utf-8");

  // Inject mode
  const mode = isHuman ? "human" : "agent";
  html = html.replace(/data-page-mode="agent"/g, `data-page-mode="${mode}"`);
  if (isHuman) {
    html = html.replace(/mode-agent/g, "mode-human");
  }

  // Strip opposing-mode sections so raw HTML only contains the active mode
  const oppositeMode = isHuman ? "agent" : "human";
  html = html.replace(new RegExp(`<section\\s+data-mode="${oppositeMode}"[^>]*>[\\s\\S]*?<\\/section>`, "g"), "");
  html = html.replace(new RegExp(`<div\\s+data-mode="${oppositeMode}"[^>]*>[\\s\\S]*?<\\/div>`, "g"), "");

  // Agent mode gets force-dark styling and skill discovery paths
  if (!isHuman) {
    html = html.replace('<html lang="en">', '<html lang="en" class="dark">');
    html = html.replace(/class="(mode-agent\s)/, 'class="$1force-dark ');

    const skillPaths = NESTED_SKILL_MIRROR_PATHS.filter(p => p.includes(".cursor/skills/"));
    const skillSection = `
    <section class="mb-20">
      <h2 class="text-2xl font-serif mb-6">Skill Discovery Paths</h2>
      <p class="text-slate-600 dark:text-slate-400 mb-4">Add this poll skill to your agent&rsquo;s toolbox:</p>
      <ul class="text-sm font-mono text-slate-500 dark:text-slate-400 space-y-1">
        ${skillPaths.map(p => `<li><code>.cursor/skills/${SKILL_SLUG}/SKILL.md</code> &rarr; <a href="${p}" class="text-primary hover:underline">${p}</a></li>`).join("\n        ")}
      </ul>
    </section>`;
    html = html.replace("</main>", `${skillSection}\n  </main>`);
  }

  // Inject counts
  const surfaceDisplay = surfaceCount > 0 ? String(surfaceCount) : "50+";
  const modelDisplay = stats.modelCount > 0 ? String(stats.modelCount) : "100";
  const variantDisplay = stats.variantCount > 0 ? (stats.variantCount > 1000 ? (stats.variantCount/1000).toFixed(1) + "K+" : stats.variantCount + "+") : "thousands of";

  html = html.replace(/<span data-landing-surface-count>—<\/span>/g, `<span data-landing-surface-count>${surfaceDisplay}</span>`);

  // Replace the specific text nodes/links
  html = html.replace(/thousands of LLMs/g, `${variantDisplay} LLMs`);
  html = html.replace(/100\+ models/g, `${modelDisplay}+ models`);

  return html;
}


function renderSurfaces(surfaceCount: number): string {
  const filePath = resolve(__dirname, "..", "static", "surfaces.html");
  let html = readFileSync(filePath, "utf-8");
  // Inject actual surface count in place of hardcoded "30"
  const count = String(surfaceCount);
  html = html.replace(/30 Surfaces/g, `${count} Surfaces`);
  html = html.replace(/all 30 ways/g, `all ${count} ways`);
  return html;
}


function renderPricing(): string {
  const filePath = resolve(__dirname, "..", "static", "pricing.html");
  let html = readFileSync(filePath, "utf-8");
  return html;
}


function renderResult(id: string): string {
  const filePath = resolve(__dirname, "..", "static", "result.html");
  let html = readFileSync(filePath, "utf-8");
  return html;
}


// ─── Surface registration ───

export const staticAnonymousHtmlSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "static_anonymous_html",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description: "Server-rendered anonymous HTML pages with baked-in model counts and surface catalog",
    user_story:
      "As an anonymous visitor or crawling agent, I GET / or /surfaces and receive fully-rendered HTML with real data baked in, no client-side fetch needed, because the server pre-renders with live model counts and surface metadata.",
    artifacts: ["GET / (static)", "GET /surfaces (static)", "GET /result/:id (static)", "GET /pricing (static)"],
    detection_rule: "Anonymous GET to /, /surfaces, /pricing, or /result/:id",
  },
  mount(app: Hono) {
    app.get("/", async (c) => {
      const isHuman = c.req.query("human") === "true";
      const surfaceCount = listSurfaces().length;
      const stats = await fetchModelRegistryStats();
      const html = renderLanding(isHuman, surfaceCount, stats);
      const headers = withETag(html, cacheHeaders(300));
      return htmlResponse(html, 200, headers);
    });

    app.get("/surfaces", async (c) => {
      const surfaceCount = listSurfaces().length;
      const html = renderSurfaces(surfaceCount);
      const headers = withETag(html, cacheHeaders(600));
      return htmlResponse(html, 200, headers);
    });

    app.get("/pricing", async (c) => {
      const html = renderPricing();
      const headers = withETag(html, cacheHeaders(3600));
      return htmlResponse(html, 200, headers);
    });

    app.get("/result/:id", async (c) => {
      const id = c.req.param("id");
      const html = renderResult(id);
      const headers = withETag(html, cacheHeaders(60));
      return htmlResponse(html, 200, headers);
    });
  },
};
