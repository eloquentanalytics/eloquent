# Agent Console — Website Spec

## 1. Purpose and stance

Approved interface for automation at `GET /`. Optimized per
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`:

- One representation, three readers (pixels, semantic HTML, a11y tree)
- Every control maps 1:1 to a documented JSON endpoint
- Verifiability over persuasion
- No build step, no framework — plain ESM + inline CSS
- Self-describing through its own catalog (the site dogfoods the library)

## 2. The four questions

1. **What this is:** h1 + tagline ("Browse the agent-surface catalog.")
2. **What you can do:** List surfaces (optionally by category), fetch one by
   pattern_id, follow discovery endpoints
3. **What the current state is:** Anonymous principal — surfaces is a public
   catalog with no auth gate
4. **What happens if you act:** JSON response displayed in output regions; every
   action emits a `surface_activation` event to the telemetry sink

## 3. Authentication model

Anonymous. Every request resolves to `{ kind: "anonymous" }`. No session, no
bearer, no API key form. The page does not call `/api/auth/me` and does not
render an auth context block.

## 4. Page structure

```
header  — h1, tagline, view toggle link to /app/
nav     — in-page anchors: List surfaces, Get surface, Discovery
main
  section: List surfaces       — form (category select) → table
  section: Get surface         — form (pattern_id) → definition list
  section: Capabilities        — static table of all endpoints this page calls
  section: Discovery           — links to /llms.txt, /api/surfaces,
                                 /.well-known/agent.json, /.well-known/mcp.json,
                                 /.well-known/oauth-protected-resource, /sitemap.xml
footer  — service name, link to /app/
```

## 5. Sections in detail

### 5.1 List surfaces

`POST /api/tools/list_surfaces`

Form field: category (select: all/standard/emerging/speculative). When `all` is
chosen the request body is `{}`; otherwise `{ "category": "<value>" }`.

Results table: pattern_id, category, user_types, artifacts.

### 5.2 Get surface

`POST /api/tools/get_surface`

Form field: pattern_id (text). Request body: `{ "pattern_id": "<value>" }`.

Output: definition list with every `SurfaceMetadata` field — pattern_id,
category, user_types, description, user_story, artifacts, detection_rule.
Missing pattern_id renders the 400 `application/problem+json` body verbatim.

### 5.3 Capabilities

Static table documenting the two tool endpoints this console calls plus the
discovery endpoints linked in §5.4.

### 5.4 Discovery

Links to library-provided machine endpoints:

| Link | Endpoint |
|---|---|
| llms.txt | `/llms.txt` |
| Surface catalog | `/api/surfaces` |
| OpenAPI catalog | `/api/openapi` |
| A2A agent card | `/.well-known/agent.json` |
| MCP server card | `/.well-known/mcp.json` |
| OAuth resource (RFC 9728) | `/.well-known/oauth-protected-resource` |
| Sitemap | `/sitemap.xml` |
| Robots | `/robots.txt` |

## 6. Files

```
src/web/agent/
  index.html   — semantic shell, inline CSS
  app.js       — plain ESM, one fetch wrapper per tool endpoint
```
