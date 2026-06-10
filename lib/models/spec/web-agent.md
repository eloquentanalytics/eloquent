# Agent Console — Website Spec

## 1. Purpose and stance

Approved interface for automation at `GET /`. Optimized per
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`:

- One representation, three readers (pixels, semantic HTML, a11y tree)
- Every control maps 1:1 to a documented JSON endpoint
- Verifiability over persuasion
- No build step, no framework — plain ESM + inline CSS
- Delegates discovery to eloquentsurfaces

## 2. The four questions

1. **What this is:** h1 + tagline ("Query the AI model catalog.")
2. **What you can do:** Model search/filter, preset resolution, worker lookup
3. **What the current state is:** Auth context (specialist ID, email)
4. **What happens if you act:** JSON response displayed in output regions

## 3. Authentication model

Session cookie (Auth0 OIDC) or Bearer token. Mutually exclusive. The
page tries `/api/auth/me` first; if 401, enables the API key form.
API key stored in `sessionStorage` only.

## 4. Page structure

```
header  — h1, tagline, view toggle link to /app/
nav     — in-page anchors: Models, Presets, Workers, Discovery
main
  section: Browse models        — form (publisher, usecase, quality_tier, limit) → table
  section: Model detail         — form (model ID) → definition list
  section: Resolve preset       — form (preset name select) → table
  section: Worker routing       — form (model ID) → worker list
  section: Capabilities         — static table of all endpoints
  section: Discovery            — links to /llms.txt, /api/surfaces, agent card, MCP card
footer  — service name, link to /app/
```

## 5. Sections in detail

### 5.1 Browse models

`GET /api/models?publisher=&usecase=&quality_tier=&limit=`

Form fields: publisher (text), usecase (select: all/generalist/code/domain),
quality_tier (select: all/frontier/efficient/standard), limit (number, default 20).

Results table: id, publisher, display_name, quality_tier, usecase, context_window,
input_cost, output_cost, tags.

### 5.2 Model detail

`GET /api/models/:id`

Input: model ID or alias. Output: definition list with all ModelInfo fields
grouped by category (identity, capabilities, pricing, performance, lifecycle).

### 5.3 Resolve preset

`GET /api/presets/:name`

Select from named presets (populated from `GET /api/presets`). Results table:
id, alias, publisher, tags.

### 5.4 Worker routing

`GET /api/models/:id/workers`

Input: model ID. Output: table of matching workers (id, name, provider,
capacity, status).

### 5.5 Capabilities

Static table documenting all API endpoints this console calls.

### 5.6 Discovery

Links to library-provided machine endpoints.

## 6. Files

```
web/agent/
  index.html   — semantic shell, inline CSS
  app.js       — plain ESM, one fetch wrapper per endpoint
```
