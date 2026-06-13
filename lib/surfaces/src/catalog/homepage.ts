/**
 * Catalog-driven agent homepage (Part 2 `web_shells` / `web-agent.md`).
 *
 * When the site is wired to a live catalog store, the agent homepage renders
 * from the PERSISTED catalog (the cross-service union) instead of this process's
 * in-memory registry. It is the catalog projection the page spec describes:
 *
 *  - surfaces come from `list_surfaces` with the DEFAULT exposure filter
 *    (`live ∪ matching-cohort experiment patterns`; `reserve` hidden), each with
 *    its nested `access_patterns[]`;
 *  - modifiers are listed ONCE (the cross-cutting aspects), via `list_modifiers`.
 *
 * The registry renderer in homepage.ts stays the fallback when no store is wired.
 */

import type { CatalogStore } from "./data.js";
import type { CatalogSurface, Modifier } from "./types.js";
import type { SurfacesConfig } from "../types.js";

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function surfaceBlock(s: CatalogSurface): string {
  const desc = esc((s.metadata as { description?: unknown }).description ?? "");
  const aps = s.access_patterns
    .map(
      (ap) =>
        `    <li><code>${esc(ap.access_key)}</code> — ${esc(ap.detection_rule)} <span class="muted">(${esc(ap.exposure)})</span></li>`,
    )
    .join("\n");
  return `<section class="surface">
  <h3><code>${esc(s.pattern_id)}</code> <span class="muted">${esc(s.service)} · ${esc(s.category)} · ${esc(s.exposure)}</span></h3>
  ${desc ? `<p>${desc}</p>` : ""}
  ${aps ? `<ul class="patterns">\n${aps}\n  </ul>` : ""}
</section>`;
}

function modifierRow(m: Modifier): string {
  const applies = m.applies_to === "all" ? "all surfaces" : m.applies_to.join(", ");
  return `    <li><code>${esc(m.modifier_id)}</code> — ${esc(m.description)} <span class="muted">(${esc(applies)})</span></li>`;
}

/**
 * Render the agent homepage from the persisted catalog. `fingerprint` (the
 * visitor fingerprint telemetry computes) gates experiment access patterns into
 * the default exposure filter.
 */
export async function renderCatalogAgentHomepage(
  store: CatalogStore,
  config: SurfacesConfig,
  fingerprint?: string,
): Promise<string> {
  const [surfaces, modifiers] = await Promise.all([
    store.listSurfaces(fingerprint ? { fingerprint } : {}),
    store.listModifiers({}),
  ]);

  const surfaceSections = surfaces.map(surfaceBlock).join("\n");
  const modifierList = modifiers.map(modifierRow).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(config.serviceName)}</title>
<style>
body{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;max-width:960px;margin:0 auto;padding:1rem;color:#222;line-height:1.5;font-size:0.875rem}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.5rem;border-bottom:1px solid #ccc;padding-bottom:.25rem}
h3{font-size:1rem;margin:1rem 0 .25rem}
.surface{margin:0 0 1rem}.muted{color:#444;font-weight:normal;font-size:.8rem}
ul.patterns,ul.modifiers{margin:.25rem 0 0;padding-left:1.25rem}
code{background:#f0f0f0;padding:.1rem .25rem;border-radius:2px}
a{color:#0366d6}
@media(prefers-color-scheme:dark){body{background:#0d1117;color:#c9d1d9}.muted{color:#8b949e}code{background:#161b22}a{color:#58a6ff}}
</style>
</head>
<body>
<h1>${esc(config.serviceName)}</h1>
<p>The persisted surface catalog — the cross-service union of every registered surface, served from the <code>surfaces</code> schema. ${surfaces.length} surface(s) live; ${modifiers.length} cross-cutting modifier(s).</p>
<p><a href="/app/">Switch to human-readable view</a></p>

<h2>Surfaces (${surfaces.length})</h2>
${surfaceSections || "<p>No surfaces registered yet.</p>"}

<h2>Modifiers (${modifiers.length})</h2>
<ul class="modifiers">
${modifierList || "    <li>None.</li>"}
</ul>

<h2>Tool Invocation</h2>
<p>Query the catalog programmatically:</p>
<ul class="modifiers">
  <li><code>POST ${esc(config.baseUrl)}/api/tools/list_surfaces</code> — list surfaces (read)</li>
  <li><code>POST ${esc(config.baseUrl)}/api/tools/get_surface</code> — one surface by pattern_id (read)</li>
  <li><code>POST ${esc(config.baseUrl)}/api/tools/list_modifiers</code> — cross-cutting modifiers (read)</li>
</ul>
</body>
</html>`;
}
