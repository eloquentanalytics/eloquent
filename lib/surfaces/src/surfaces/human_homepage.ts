/**
 * human_homepage — declaration-only surface (no mount) for the human-readable
 * homepage variant. Activated via GET /?view=human; the agent_homepage surface
 * handles routing and delegates here.
 *
 * The stock renderer produces a styled HTML page describing the service and its
 * surfaces. Hosts override it via config.overrides.human_homepage.
 */

import { listSurfaces } from "../registry.js";
import type { SurfaceRegistration, SurfacesConfig } from "../types.js";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Stock human homepage renderer. Produces a styled HTML page with service info,
 * discovery links, and a surface overview table.
 */
export function stockHumanHomepage(config: SurfacesConfig): string {
  const surfaces = listSurfaces();

  const standard = surfaces.filter((s) => s.category === "standard");
  const emerging = surfaces.filter((s) => s.category === "emerging");
  const speculative = surfaces.filter((s) => s.category === "speculative");

  const profile = config.serviceProfile;
  const hero = profile
    ? `<p class="hero">${escapeHtml(profile.coreClaim)}</p>
  <p class="tagline">${escapeHtml(profile.tagline)}</p>`
    : `<p class="muted">Powered by <strong>eloquentsurfaces</strong> — a framework for building services that are discoverable and invocable by both humans and AI agents.</p>`;

  const surfaceRows = (items: typeof surfaces) =>
    items
      .map(
        (s) => `<tr>
      <td><code>${escapeHtml(s.pattern_id)}</code></td>
      <td>${escapeHtml(s.category)}</td>
      <td>${escapeHtml(s.description)}</td>
      <td>${s.user_types.map((u) => escapeHtml(u)).join(", ")}</td>
      <td>${s.artifacts.map((a) => `<code>${escapeHtml(a)}</code>`).join(", ")}</td>
    </tr>`,
      )
      .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(config.serviceName)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 1100px; margin: 0 auto; padding: 2rem 1rem; }
    h1 { font-size: 1.8rem; margin-bottom: 0.5rem; }
    h2 { font-size: 1.3rem; margin: 2rem 0 0.75rem; border-bottom: 1px solid #e0e0e0; padding-bottom: 0.25rem; }
    p { margin-bottom: 1rem; }
    nav { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 1rem 0 2rem; }
    nav a { display: inline-block; padding: 0.3rem 0.75rem; background: #f0f0f0; border-radius: 4px; text-decoration: none; color: #333; font-size: 0.85rem; font-family: monospace; }
    nav a:hover { background: #e0e0e0; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; margin-bottom: 1.5rem; }
    th, td { text-align: left; padding: 0.5rem 0.75rem; border-bottom: 1px solid #e8e8e8; }
    th { background: #f8f8f8; font-weight: 600; }
    code { background: #f4f4f4; padding: 0.1rem 0.3rem; border-radius: 3px; font-size: 0.85em; }
    .muted { color: #666; font-size: 0.9rem; }
    .hero { font-size: 2rem; line-height: 1.15; font-weight: 700; text-transform: uppercase; letter-spacing: -0.01em; margin: 0.25rem 0 0.5rem; }
    .tagline { font-size: 1.1rem; font-weight: 600; margin-bottom: 1rem; }
    .view-toggle { font-size: 0.85rem; margin-bottom: 1.5rem; }
  </style>
</head>
<body>
  <h1>${escapeHtml(config.serviceName)}</h1>
  ${hero}
  <p class="view-toggle"><a href="/?view=agent">Switch to agent view</a></p>

  <h2>Discovery Endpoints</h2>
  <nav>
    <a href="/robots.txt">robots.txt</a>
    <a href="/sitemap.xml">sitemap.xml</a>
    <a href="/.well-known/agent.json">A2A Agent Card</a>
    <a href="/.well-known/mcp.json">MCP Server Card</a>
    <a href="/.well-known/oauth-authorization-server">OAuth Discovery</a>
    <a href="/api/surfaces">Surface Catalog</a>
    <a href="/api/openapi">OpenAPI</a>
    <a href="/llms.txt">llms.txt</a>
  </nav>

  <h2>Registered Surfaces</h2>
  <p>${surfaces.length} surfaces registered across ${standard.length} standard, ${emerging.length} emerging, and ${speculative.length} speculative.</p>

  <table>
    <thead>
      <tr><th>pattern_id</th><th>category</th><th>description</th><th>user_types</th><th>artifacts</th></tr>
    </thead>
    <tbody>
      ${surfaceRows(surfaces)}
    </tbody>
  </table>

</body>
</html>`;
}

export const humanHomepageSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "human_homepage",
    category: "standard",
    user_types: ["human"],
    description:
      "Human-readable homepage with styled layout, discovery links, and surface overview",
    user_story:
      "As a human visitor, I navigate to /?view=human to see a styled overview of the service — what it does, what discovery endpoints exist, and what surfaces are registered — without needing to parse machine-formatted data.",
    artifacts: ["GET /?view=human"],
    detection_rule: "GET request to / with query parameter view=human",
  },
  // Declaration-only: no mount(). The agent_homepage surface handles routing
  // and delegates to the human renderer when ?view=human.
};
