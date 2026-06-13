/**
 * agent_homepage — builtin surface that serves the homepage at GET /.
 *
 * Per SERVICE_ACTIVATION, `/` is the agent/discovery face — every visitor at /
 * gets the agent view by default, regardless of user-agent. Humans are steered
 * to the dedicated SPA at `humanAppPath` (default `/app`). An explicit
 * `?view=human` is still honored as a stock fallback (useful when no human SPA
 * is mounted), but the canonical human experience is the host-served app at
 * `humanAppPath`. There is no user-agent sniffing.
 *
 * Content for the resolved view is resolved by, in order:
 *   1. config.distributions[view] — a prebuilt, purpose-built UI (served verbatim)
 *   2. config.overrides[view_homepage] — a host render function
 *   3. stock renderer — serviceProfile decision object (agent) or styled overview
 */

import { collectTools, listSurfaces } from "../registry.js";
import { computeVisitorFingerprint } from "../telemetry.js";
import type {
  RequestContext,
  SurfaceRegistration,
  SurfacesConfig,
  ToolDescriptor,
} from "../types.js";
import { stockHumanHomepage } from "./human_homepage.js";
import { renderServiceProfileJsonLd, renderServiceProfileSections } from "./service_profile.js";

const SURFACE_ID = "agent_homepage";

type HomepageView = "agent" | "human";

/**
 * Resolve which view to serve. Agent view is the default for every visitor;
 * `?view=human` is honored only as an explicit stock fallback. No UA sniffing.
 */
export function resolveHomepageView(ctx: RequestContext): HomepageView {
  return ctx.query("view") === "human" ? "human" : "agent";
}

/** Resolve the HTML for a view: prebuilt distribution -> override fn -> stock. */
export function resolveHomepageHtml(view: HomepageView, config: SurfacesConfig): string {
  const distribution = config.distributions?.[view];
  if (distribution) return distribution.indexHtml;

  const overrideKey = view === "human" ? "human_homepage" : "agent_homepage";
  const override = config.overrides?.[overrideKey] as
    | ((cfg: SurfacesConfig) => string)
    | undefined;
  if (override) return override(config);

  return view === "human" ? stockHumanHomepage(config) : stockAgentHomepage(config);
}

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
    { path: "/.well-known/oauth-protected-resource", description: "OAuth protected resource metadata (RFC 9728)" },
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

  const profile = config.serviceProfile;
  const profileSections = profile ? renderServiceProfileSections(profile) : "";
  const profileJsonLd = renderServiceProfileJsonLd(config);
  const humanAppPath = config.humanAppPath ?? "/app";

  const masthead = profile
    ? `<p class="masthead">${escapeHtml(config.serviceName)}</p>
${profileSections}
<hr>
<h2>Service interface reference</h2>
<p class="muted">Discovery endpoints, tools, and surfaces exposed by this service.</p>`
    : `<h1>${escapeHtml(config.serviceName)}</h1>
<p>This service is powered by <strong>eloquentsurfaces</strong>. It exposes ${surfaces.length} interaction surfaces, ${tools.length} tool(s), and standard discovery endpoints.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(config.serviceName)}</title>
<style>
body{font-family:monospace;max-width:960px;margin:0 auto;padding:1rem;color:#222;line-height:1.4}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.5rem;border-bottom:1px solid #ccc;padding-bottom:.25rem}h3{font-size:1rem;margin-top:1rem}
h1.hero{font-size:2rem;line-height:1.15;letter-spacing:-.01em;text-transform:uppercase;border:0;margin:.25rem 0 .5rem}
.masthead{font-size:.85rem;color:#666;text-transform:uppercase;letter-spacing:.08em;margin:0}
.tagline{font-size:1.05rem;font-weight:600;margin:.25rem 0 .5rem}
section{margin-top:1.25rem}
hr{border:0;border-top:2px solid #ddd;margin:2rem 0 .5rem}
ul{margin:.25rem 0 .5rem 1.25rem}
table{width:100%;border-collapse:collapse;font-size:.85rem;margin:.5rem 0}
th,td{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #e0e0e0}
th{background:#f5f5f5}
code{background:#f0f0f0;padding:.1rem .25rem;border-radius:2px;font-size:.9em}
pre{background:#f0f0f0;padding:.5rem;border-radius:4px;overflow-x:auto;font-size:.8rem;margin:0}
a{color:#0366d6}
.muted{color:#666;font-size:.9rem}
.view-toggle{font-size:.85rem;margin-top:.5rem}
</style>
${profileJsonLd}
</head>
<body>
${masthead}
<p class="view-toggle"><a href="${escapeHtml(humanAppPath)}">Switch to human-readable view</a></p>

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
    router.get("/", async (ctx) => {
      const view = resolveHomepageView(ctx);
      // Content negotiation on / varies by user-agent; keep caches honest.
      ctx.setHeader("Vary", "User-Agent");

      // Catalog-driven agent view: when a live catalog resolver is wired and no
      // prebuilt distribution overrides it, render `/` from the persisted
      // cross-service catalog (Part 2 web_shells). Falls through to the registry
      // renderer on any store error so a catalog outage never blanks the page.
      if (view === "agent" && config.catalogHomepage && !config.distributions?.agent) {
        try {
          const fingerprint = computeVisitorFingerprint(ctx.clientIp, ctx.header("user-agent") ?? "");
          return ctx.html(await config.catalogHomepage(fingerprint));
        } catch {
          // fall through to the registry/stock renderer below
        }
      }

      return ctx.html(resolveHomepageHtml(view, config));
    });
  },
};
