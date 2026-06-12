# Agent Console — Website Spec

## 1. Purpose and stance

Approved interface for automation at `GET /`. Optimized per
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`:

- One representation, three readers (pixels, semantic HTML, a11y tree)
- Every control maps 1:1 to a documented JSON endpoint
- Verifiability over persuasion
- No build step, no framework — plain ESM + inline CSS
- All styling is a small inline `<style>` block:
  - Font: monospace throughout (`ui-monospace, SFMono-Regular, Menlo, "Courier New", monospace`)
  - Minimum font size: 0.875rem (14px) for all visible text — labels, table cells, code blocks, nav; nothing smaller
  - Body text: `#222` on `#fff`; muted/secondary text no lighter than `#444` (WCAG AA 4.5:1 floor)
  - Explicit `@media (prefers-color-scheme: dark)` overrides — never rely on browser auto-inversion
  - Large targets; one obvious primary action per section; destructive actions visually distinct (border + explicit label), never color-only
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

## 6. Security: DOM injection rule

API data from any endpoint (including `/api/auth/me`) must **never** be
interpolated into `innerHTML`. Use `element.textContent` or
`document.createElement` + `textContent` assignment for all user-supplied
values.

This rule applies consistently across both web shells:

- `web/human/app.js` escapes via an `esc()` helper before any `innerHTML`
  interpolation (models-D8 precedent).
- `web/agent/app.js` avoids `innerHTML` with user data entirely — it uses
  `textContent`/`createElement` throughout (models-D9 requirement).

**Affected location (D9):** the `bootstrap()` function previously wrote
`statusEl.innerHTML = \`<span ...>Signed in as ${r.data.email || r.data.specialistId}</span>\``
— an XSS vector if an attacker controls the email or specialistId value
stored in the account service. The fix replaces this with `createElement` +
`textContent` assignment, consistent with every other dynamic output in the
file.

## 7. Files

```
web/agent/
  index.html   — semantic shell, inline CSS
  app.js       — plain ESM, one fetch wrapper per endpoint
```
