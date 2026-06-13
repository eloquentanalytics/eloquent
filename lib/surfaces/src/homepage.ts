import { collectTools, listSurfaces } from "./registry.js";
import type { SurfacesConfig } from "./types.js";

/**
 * Agent-focused homepage fallback for the surfaces catalog deployment.
 * Used when no prebuilt distribution is loaded at src/web/agent/.
 */
export function renderAgentHomepage(config: SurfacesConfig): string {
  const surfaces = listSurfaces();
  const tools = collectTools();

  const toolSection = tools
    .map(
      (t) => `### ${t.name}

${t.description}

\`\`\`
POST ${config.baseUrl}/api/tools/${t.name}
Content-Type: application/json

${JSON.stringify(t.inputSchema, null, 2)}
\`\`\``,
    )
    .join("\n\n");

  const surfaceList = surfaces
    .map((s) => `- **${s.pattern_id}** (${s.category}) — ${s.description}  \n  Artifacts: ${s.artifacts.join(", ")}`)
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${config.serviceName}</title>
<style>
:root{color-scheme:light dark}
body{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;max-width:960px;margin:0 auto;padding:1rem;color:#222;background:#fff;line-height:1.4;font-size:0.875rem}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.5rem;border-bottom:1px solid #ccc;padding-bottom:.25rem}h3{font-size:1rem;margin-top:1rem}
pre{background:#f0f0f0;padding:.75rem;border-radius:4px;overflow-x:auto;font-size:0.875rem;margin:.5rem 0}
code{background:#f0f0f0;padding:.1rem .25rem;border-radius:2px}
a{color:#0366d6}
.muted{color:#444}
.view-toggle{font-size:0.875rem;margin-top:.5rem}
@media(prefers-color-scheme:dark){
  body{color:#eee;background:#111}
  .muted{color:#aaa}
  pre,code{background:#1a1a1a}
  a{color:#6ab0f5}
}
</style>
</head>
<body>
<h1>${config.serviceName}</h1>
<p>This is the <strong>eloquentsurfaces</strong> catalog — a self-referential deployment where the surface catalog is both the content and the queryable backend. ${surfaces.length} surfaces are registered and ${tools.length} tool(s) are available for programmatic queries.</p>
<p class="view-toggle"><a href="/app/">Switch to human-readable view</a></p>

<h2>Discovery Endpoints</h2>
<pre>
GET ${config.baseUrl}/robots.txt            — Robots exclusion protocol
GET ${config.baseUrl}/sitemap.xml           — XML sitemap
GET ${config.baseUrl}/.well-known/agent.json — A2A agent card
GET ${config.baseUrl}/.well-known/mcp.json   — MCP server card
GET ${config.baseUrl}/api/surfaces           — Surface catalog (JSON)
GET ${config.baseUrl}/api/openapi            — OpenAPI specification
GET ${config.baseUrl}/llms.txt               — LLM-readable description
</pre>

<h2>Tool Invocation</h2>
<p>Tools accept JSON POST bodies and return JSON. Use these to query the catalog programmatically.</p>

${toolSection}

<h2>Registered Surfaces (${surfaces.length})</h2>
${surfaceList}

</body>
</html>`;
}

/**
 * Human-focused homepage fallback for the surfaces catalog deployment.
 * Used when no prebuilt distribution is loaded at src/web/human/.
 */
export function renderHumanHomepage(config: SurfacesConfig): string {
  const surfaces = listSurfaces();

  const standard = surfaces.filter((s) => s.category === "standard");
  const emerging = surfaces.filter((s) => s.category === "emerging");
  const speculative = surfaces.filter((s) => s.category === "speculative");

  const surfaceRows = (items: typeof surfaces) =>
    items
      .map(
        (s) => `<tr>
      <td><code>${s.pattern_id}</code></td>
      <td>${s.category}</td>
      <td>${s.description}</td>
      <td>${s.user_types.join(", ")}</td>
      <td>${s.artifacts.map((a) => `<code>${a}</code>`).join(", ")}</td>
    </tr>`,
      )
      .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${config.serviceName}</title>
  <style>
    :root { color-scheme: light dark; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; font-size: 0.875rem; line-height: 1.6; color: #222; background: #fff; max-width: 1100px; margin: 0 auto; padding: 2rem 1rem; }
    h1 { font-size: 1.8rem; margin-bottom: 0.5rem; }
    h2 { font-size: 1.3rem; margin: 2rem 0 0.75rem; border-bottom: 1px solid #e0e0e0; padding-bottom: 0.25rem; }
    p { margin-bottom: 1rem; }
    nav { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 1rem 0 2rem; }
    nav a { display: inline-block; padding: 0.3rem 0.75rem; background: #f0f0f0; border-radius: 4px; text-decoration: none; color: #333; font-size: 0.875rem; }
    nav a:hover { background: #e0e0e0; }
    table { width: 100%; border-collapse: collapse; font-size: 0.875rem; margin-bottom: 1.5rem; }
    th, td { text-align: left; padding: 0.5rem 0.75rem; border-bottom: 1px solid #e8e8e8; }
    th { background: #f8f8f8; font-weight: 600; }
    code { background: #f4f4f4; padding: 0.1rem 0.3rem; border-radius: 3px; }
    pre { background: #f4f4f4; padding: 1rem; border-radius: 6px; overflow-x: auto; font-size: 0.875rem; margin: 0.5rem 0 1rem; }
    .muted { color: #444; font-size: 0.875rem; }
    .view-toggle { font-size: 0.875rem; margin-bottom: 1.5rem; }
    @media (prefers-color-scheme: dark) {
      body { color: #eee; background: #111; }
      .muted { color: #aaa; }
      nav a { background: #1a1a1a; color: #ccc; }
      nav a:hover { background: #222; }
      th { background: #1a1a1a; }
      th, td { border-bottom-color: #2a2a2a; }
      code, pre { background: #1a1a1a; }
      a { color: #6ab0f5; }
    }
  </style>
</head>
<body>
  <h1>${config.serviceName}</h1>
  <p class="muted">A self-referential site built with <strong>eloquentsurfaces</strong>. The surface catalog below is both the site's content and its queryable backend.</p>
  <p class="view-toggle"><a href="/">Switch to agent view</a></p>

  <h2>Discovery Endpoints</h2>
  <nav>
    <a href="/robots.txt">robots.txt</a>
    <a href="/sitemap.xml">sitemap.xml</a>
    <a href="/.well-known/agent.json">A2A Agent Card</a>
    <a href="/.well-known/mcp.json">MCP Server Card</a>
    <a href="/.well-known/oauth-protected-resource">OAuth Discovery</a>
    <a href="/api/surfaces">Surface Catalog</a>
    <a href="/api/openapi">OpenAPI</a>
    <a href="/llms.txt">llms.txt</a>
  </nav>

  <h2>Surface Catalog</h2>
  <p>${surfaces.length} surfaces registered across ${standard.length} standard, ${emerging.length} emerging, and ${speculative.length} speculative.</p>

  <table>
    <thead>
      <tr><th>pattern_id</th><th>category</th><th>description</th><th>user_types</th><th>artifacts</th></tr>
    </thead>
    <tbody>
      ${surfaceRows(surfaces)}
    </tbody>
  </table>

  <h2>Agent Tools</h2>
  <p>Two tools are available for programmatic catalog queries. Both accept JSON bodies and return JSON.</p>

  <h3 style="font-size: 1rem; margin-top: 1rem;"><code>POST /api/tools/list_surfaces</code></h3>
  <p>List all surfaces, optionally filtered by category.</p>
  <pre>curl -s -X POST ${config.baseUrl}/api/tools/list_surfaces | jq .

# Filter by category:
curl -s -X POST ${config.baseUrl}/api/tools/list_surfaces \\
  -H 'content-type: application/json' \\
  -d '{"category":"standard"}' | jq .</pre>

  <h3 style="font-size: 1rem; margin-top: 1rem;"><code>POST /api/tools/get_surface</code></h3>
  <p>Get detailed metadata for a single surface.</p>
  <pre>curl -s -X POST ${config.baseUrl}/api/tools/get_surface \\
  -H 'content-type: application/json' \\
  -d '{"pattern_id":"robots_txt"}' | jq .</pre>

  <p class="muted" style="margin-top:2rem;border-top:1px solid #e0e0e0;padding-top:1rem;">For programmatic access, use the agent console at <a href="/">/</a>.</p>

</body>
</html>`;
}
