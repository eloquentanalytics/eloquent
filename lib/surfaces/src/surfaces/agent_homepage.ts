/**
 * agent_homepage — builtin surface that serves a stock homepage at GET /.
 *
 * Default (no query param) renders an agent-focused page listing discovery
 * endpoints, tools, and registered surfaces. When ?view=human, delegates to
 * the human_homepage renderer instead.
 *
 * Hosts override the stock content via config.overrides.agent_homepage and
 * config.overrides.human_homepage (render functions).
 */

import { collectTools, listSurfaces } from "../registry.js";
import type { SurfaceRegistration, SurfacesConfig, ToolDescriptor } from "../types.js";
import { stockHumanHomepage } from "./human_homepage.js";

const SURFACE_ID = "agent_homepage";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Stock agent homepage renderer. Produces minimal HTML structured for agent
 * parsing: service info, discovery endpoints, tools, and surfaces.
 */
export function stockAgentHomepage(config: SurfacesConfig): string {
  const surfaces = listSurfaces();
  const tools = collectTools();

  const discoveryEndpoints = [
    { path: "/robots.txt", description: "Robots exclusion protocol" },
    { path: "/sitemap.xml", description: "XML sitemap" },
    { path: "/.well-known/agent.json", description: "A2A agent card" },
    { path: "/.well-known/mcp.json", description: "MCP server card" },
    { path: "/.well-known/oauth-authorization-server", description: "OAuth authorization server metadata" },
    { path: "/api/surfaces", description: "Machine-readable surface catalog (JSON)" },
    { path: "/api/openapi", description: "OpenAPI specification" },
    { path: "/llms.txt", description: "LLM-readable service description" },
  ];

  const discoveryRows = discoveryEndpoints
    .map(
      (e) =>
        `<tr><td><code>${escapeHtml(e.path)}</code></td><td><a href="${escapeHtml(e.path)}">${escapeHtml(config.baseUrl + e.path)}</a></td><td>${escapeHtml(e.description)}</td></tr>`,
    )
    .join("\n");

  const toolRows = tools
    .map((t: ToolDescriptor) => {
      const schema = JSON.stringify(t.inputSchema, null, 2);
      return `<tr><td><code>${escapeHtml(t.name)}</code></td><td>${escapeHtml(t.description)}</td><td><pre>${escapeHtml(schema)}</pre></td></tr>`;
    })
    .join("\n");

  const grouped: Record<string, typeof surfaces> = { standard: [], emerging: [], speculative: [] };
  for (const s of surfaces) {
    (grouped[s.category] ??= []).push(s);
  }

  const surfaceSection = (["standard", "emerging", "speculative"] as const)
    .filter((cat) => (grouped[cat]?.length ?? 0) > 0)
    .map((cat) => {
      const rows = grouped[cat]!
        .map(
          (s) =>
            `<tr><td><code>${escapeHtml(s.pattern_id)}</code></td><td>${escapeHtml(s.description)}</td><td>${s.user_types.map((u) => escapeHtml(u)).join(", ")}</td><td>${s.artifacts.map((a) => `<code>${escapeHtml(a)}</code>`).join(", ")}</td></tr>`,
        )
        .join("\n");
      return `<h3>${cat}</h3>\n<table><thead><tr><th>pattern_id</th><th>description</th><th>user_types</th><th>artifacts</th></tr></thead><tbody>\n${rows}\n</tbody></table>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(config.serviceName)}</title>
<style>
body{font-family:monospace;max-width:960px;margin:0 auto;padding:1rem;color:#222;line-height:1.4}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.5rem;border-bottom:1px solid #ccc;padding-bottom:.25rem}h3{font-size:1rem;margin-top:1rem}
table{width:100%;border-collapse:collapse;font-size:.85rem;margin:.5rem 0}
th,td{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #e0e0e0}
th{background:#f5f5f5}
code{background:#f0f0f0;padding:.1rem .25rem;border-radius:2px;font-size:.9em}
pre{background:#f0f0f0;padding:.5rem;border-radius:4px;overflow-x:auto;font-size:.8rem;margin:0}
a{color:#0366d6}
.view-toggle{font-size:.85rem;margin-top:.5rem}
</style>
</head>
<body>
<h1>${escapeHtml(config.serviceName)}</h1>
<p>This service is powered by <strong>eloquentsurfaces</strong>. It exposes ${surfaces.length} interaction surfaces, ${tools.length} tool(s), and standard discovery endpoints.</p>
<p class="view-toggle"><a href="/?view=human">Switch to human-readable view</a></p>

<h2>Discovery Endpoints</h2>
<table>
<thead><tr><th>Path</th><th>URL</th><th>Description</th></tr></thead>
<tbody>
${discoveryRows}
</tbody>
</table>

<h2>Available Tools</h2>
${
  tools.length > 0
    ? `<table>
<thead><tr><th>Name</th><th>Description</th><th>Input Schema</th></tr></thead>
<tbody>
${toolRows}
</tbody>
</table>`
    : "<p>No tools registered.</p>"
}

<h2>Registered Surfaces</h2>
${surfaceSection}

</body>
</html>`;
}

export const agentHomepageSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: SURFACE_ID,
    category: "standard",
    user_types: ["coding_agent"],
    description:
      "Agent-focused homepage listing discovery endpoints, tools, and registered surfaces",
    user_story:
      "As a coding agent, I fetch GET / to understand what this service exposes — discovery endpoints, available tools, and interaction surfaces — so I can decide how to interact with it.",
    artifacts: ["GET /"],
    detection_rule: "GET request to /",
  },
  mount(router, { config }) {
    router.get("/", (ctx) => {
      const view = ctx.query("view");

      if (view === "human") {
        const humanRender = config.overrides?.human_homepage as
          | ((cfg: SurfacesConfig) => string)
          | undefined;
        const html = humanRender ? humanRender(config) : stockHumanHomepage(config);
        return ctx.html(html);
      }

      const agentRender = config.overrides?.agent_homepage as
        | ((cfg: SurfacesConfig) => string)
        | undefined;
      const html = agentRender ? agentRender(config) : stockAgentHomepage(config);
      return ctx.html(html);
    });
  },
};
