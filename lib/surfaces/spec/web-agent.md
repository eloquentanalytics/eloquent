# Agent Console — Catalog Site Web Spec

The agent console is a page of the **catalog site** (SPEC.md Part 2,
`catalog_site`), not of the framework library. It is the catalog *browser*: it
reads the surfaces catalog through the site's read tools and renders the
registry. The framework (Part 1) has no web shell of its own — the console
belongs to the service that exposes the catalog.

## 1. Purpose and stance

Approved interface for automation at `GET /`. Optimized per
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`:

- One representation, three readers (pixels, semantic HTML, a11y tree)
- Every control maps 1:1 to a documented JSON endpoint
- Verifiability over persuasion
- No build step, no framework — plain ESM + inline CSS
- Self-describing through its own catalog (the site dogfoods the framework):
  the catalog the console browses is the **persisted** `surfaces` schema —
  `surface` ⊇ `access_pattern`, plus `modifier` and `experiment` (SPEC.md
  `catalog_schema`) — served by the `list_surfaces` / `list_modifiers` /
  `get_surface` read tools (SPEC.md `catalog_tools`), not an in-process snapshot.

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

## 3a. Typography and contrast floor

Per `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`, the console's inline CSS carries
the standard agent-legibility block. This is a contract, not a suggestion — a
screenshot reader and an a11y tree both depend on it:

- **Font:** a monospace stack —
  `font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;`
- **Minimum body size:** `0.875rem` (14px) floor; nothing smaller anywhere on
  the page, including table cells and the discovery link list.
- **Contrast (light, default):** body text `#222` on a near-white background;
  secondary/muted text (labels, table sub-text, footer) no lighter than `#444`.
  Both clear WCAG AA against white.
- **Dark-mode override:** under `@media (prefers-color-scheme: dark)`, invert to
  a near-black background with body text `#eee` and secondary text no darker than
  `#bbb`, preserving the same AA contrast in reverse. Links remain visibly
  distinct in both modes.
- **Layout:** `max-width` content column (≈960px), generous `line-height`
  (≈1.4), large tap/click targets; no reliance on color alone to convey state.

```css
:root { color-scheme: light dark; }
body {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas,
    "Liberation Mono", monospace;
  font-size: 0.875rem;          /* 14px floor */
  line-height: 1.4;
  max-width: 960px;
  margin: 0 auto;
  padding: 1rem;
  color: #222;                  /* body */
  background: #fff;
}
.muted, td.sub, footer { color: #444; }   /* secondary ≥ #444 */
@media (prefers-color-scheme: dark) {
  body { color: #eee; background: #111; }
  .muted, td.sub, footer { color: #bbb; }
}
```

## 4. Page structure

The page is a **projection of the catalog**, not a hand-authored document. It is
the rendered result of `list_surfaces` + `list_modifiers` filtered to
`exposure = live ∪ (experiment patterns whose cohort matches this visitor's
fingerprint)`. `reserve` rows never render; `experiment` rows render only for
their assigned cohort. Three tiers, top to bottom:

```
header    — h1, tagline, view toggle link to /app/
modifiers — ONE cross-cutting band: the live modifiers (content negotiation,
            dry-run, cost headers), stated once, "works on every surface below"
nav       — in-page anchors, one per surface
main
  per surface (umbrella card):
    h2 + description + when_to_use + maturity badge (standard|emerging|speculative)
    access_patterns[]  — one row each: how to invoke (path/method/header/tag),
                         + live | in-trial badge. This is the "color on the nuance."
  section: Discovery — the out-of-page sibling surfaces (llms.txt, /api/surfaces,
                       /.well-known/agent.json|mcp.json|oauth-protected-resource,
                       /sitemap.xml) — "use these instead of driving the page"
footer    — service name, link to /app/, count of reserve surfaces held back
```

The old per-page "Capabilities" table is gone: the endpoint list is now the
`access_patterns[]` rendered under each surface, derived from the catalog rather
than hand-maintained, so it cannot drift from what the service actually exposes.

## 5. Sections in detail

### 5.1 List surfaces

`POST /api/tools/list_surfaces`

Form field: category (select: all/standard/emerging/speculative). When `all` is
chosen the request body is `{}`; otherwise `{ "category": "<value>" }`.

Results table: service, pattern_id, category, user_types, artifacts. The
`service` column is meaningful because the catalog is cross-service (SPEC.md
`catalog_schema`): the same `pattern_id` (e.g. `robots_txt`) appears once per
registering service. Live rows only by default; the form may expose an
"include deprecated" toggle that adds `{ "includeDeprecated": true }`, in which
case deprecated rows render with their `deprecated_at` shown and visibly marked
(text label, not color alone, per §3a).

### 5.2 Get surface

`POST /api/tools/get_surface`

Form fields: pattern_id (text), optional service (text). Request body:
`{ "pattern_id": "<value>" }`, or `{ "pattern_id": "<value>", "service": "<svc>" }`
to disambiguate when the same `pattern_id` is registered by more than one
service. With `service` omitted and multiple matches, the output is the list of
matching rows; with it supplied (or a single match) it is one definition list.

Output: definition list with every `SurfaceMetadata` field — service, pattern_id,
category, user_types, description, user_story, artifacts, detection_rule — plus
`registered_at` / `updated_at` and `deprecated_at` (null when live). Missing
pattern_id, or no matching row, renders the 400 `application/problem+json` body
verbatim.

### 5.3 Capabilities

Static table documenting the two tool endpoints this console calls plus the
discovery endpoints linked in §5.4.

### 5.4 Discovery

Links to the framework-provided machine endpoints the site mounts:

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

`/.well-known/agent.json` is served by `a2a_delegation_surface` (it owns both
the card and the `POST /api/a2a/tasks/send` task endpoint); `a2a_agent_card` is
declaration-only and appears in the catalog but mounts no route — see SPEC.md
`a2a_card_ownership`.

## 6. Files

```
src/web/agent/
  index.html   — semantic shell, inline CSS
  app.js       — plain ESM, one fetch wrapper per tool endpoint
```
