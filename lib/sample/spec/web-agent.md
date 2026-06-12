# Agent Console — Website Spec

> **Status: initial spec.** No implementation exists yet (see
> `./SPEC.md` banner). This document leads.

The root of the **agent-facing** sample website. This directory
(`src/web/agent/`) is the website: its `index.html` is served verbatim
at `GET /` for every visitor (no user-agent sniffing). Real browsers and
automated clients alike land here; humans follow the visible "Switch to
human view" link to `/app/` (the human dashboard is a later milestone —
until it ships the link targets the path and may 404 honestly). Its
`app.js` is served under `/_agent/app.js`.

This spec governs the design of *this site*. The generic sample surface
(API, lifecycle, fan-out semantics) lives in `./SPEC.md`; the design
principles this site optimizes for live in
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`. Where the two disagree about
layout or copy, this file wins for this site.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation against
sample** and is served at `/`. Its single job: let a coding agent or
browser agent — already in possession of an `eqk-…` key — operate the
candidate fan-out service with the least possible ambiguity. Create a
sample against a prompt and a source list, inspect a sample by ID, fetch
its candidate results (structured and `<ELOQUENT_BREAK>`-joined), cancel
a running sample.

Design stance, in priority order:

1. **One representation, three readers.** The page must answer the same
   questions as rendered pixels, as semantic HTML, and as an
   accessibility tree. Never encode meaning only in icons, color,
   layout, or post-load JS state.
2. **Every control maps 1:1 to a documented JSON endpoint.** A button
   labeled "Create sample" calls exactly `POST /v1/samples`. The page is
   a thin, honest shell over the API in `./SPEC.md` §5. There is no
   hidden client state that the API doesn't also expose.
3. **Verifiability over persuasion.** State what the service does, what
   each action will do, and how much (if anything) it costs. No
   marketing.
4. **Tiered action safety.** Read actions are free and default. Writes
   are explicit. Money-spending or destructive actions (create a sample
   — which posts one billable job per slot — and cancel a sample) carry
   visible consequence text adjacent to the control.

This site does not own discovery surfaces (`llms.txt`, `sitemap.xml`,
A2A/MCP cards, OpenAPI passthrough); those come from `lib/surfaces` per
`./SPEC.md` §9 and are linked from §4.7 below.

### 1.2 Auth gate

Sample exposes no OAuth. The only auth path is the bearer middleware in
`./SPEC.md` §4: every `/v1/*` call requires
`Authorization: Bearer eqk-…` (or the master `ELOQUENT_API_KEY`).

The shell therefore opens in one state — **pre-auth** — with a prominent
"Connect with API key" form. The key is held in `sessionStorage` only
(key `eq_sample_api_key`), never written to the DOM after entry, never
persisted to `localStorage`. A coding agent that launched the page from
a script can pre-set the key via `sessionStorage` outside the form.

## 2. The four questions

Per `DESIGNING_WEB_PAGES_FOR_AGENTS.md`, the page answers four questions
quickly and redundantly, in source order, near the top of `<main>`:

- **What this is** — the `<h1>` and a one-line purpose paragraph: "One
  prompt, N response sources; every candidate returned raw, in source
  order, before any synthesis collapses them."
- **What you can do here** — a "Next actions" capability list with
  anchor links to each section.
- **What the current state is** — once connected, the context block
  (most recently created sample id this session, its live status).
- **What happens if you act** — `aria-describedby` consequence text on
  every write button (create spends money — one job per slot; cancel
  stops pending children but keeps delivered results).

## 3. Page structure (single document, server-rendered shell)

```
GET /                       agent index.html (this site)
  <header>
    <h1>                    "Eloquent Sample — Candidate Response Console"
    purpose paragraph
    <nav aria-label="Primary">     in-page anchors + view toggle
  <main id="main">
    §Identity      (Connect-with-key form; Disconnect when connected)
    §Context       (dl: last sample id, live status)            [post-auth]
    §Create a sample           (POST /v1/samples)
    §Inspect a sample          (GET /v1/samples/{id})
    §Results                   (GET /v1/samples/{id}/results)
    §Cancel                    (DELETE /v1/samples/{id})
    §Capabilities              (the documented endpoints this page calls)
    §Discovery                 (links to library-provided machine endpoints)
  <footer>         "Switch to human view" → /app/, llms.txt, openapi
```

Rules:

- One `<h1>`; every section is a `<section aria-labelledby>` with an
  `<h2>`. Logical heading ranks, no skips.
- Native landmarks (`header`, `nav`, `main`, `footer`); the single
  `nav` is labeled `Primary`.
- Tabular data (candidates, capabilities) uses real `<table>` with
  `<caption>`, `<thead>`, `<th scope="col">`. No icon-only row buttons.
- Every interactive element has a unique, descriptive accessible name
  stating destination or effect ("Create sample", "Inspect sample
  {id}", "Fetch results for sample {id}", "Cancel sample {id}"). No
  bare "Submit"/"Go"/"OK".
- Forms: `<label for>` above each field; format hints adjacent;
  required and invalid exposed via `required` / `aria-invalid`; no
  placeholder-as-label.
- Dynamic results render into a `role="status" aria-live="polite"`
  region with visible text; errors into `role="alert"`. Every API
  call's outcome — including HTTP code and body — is announced and
  shown as text.
- A persistent session **Read-only** toggle (default on). While on,
  write controls are `disabled` with an announced reason. Client
  convenience, not a security boundary — the API is the boundary.

### 3.1 Typography

All text on this site is monospace, sized and colored for machine and
human legibility alike. The inline `<style>` block (§5) must contain
exactly this baseline (extending it is fine; lowering it is not):

```css
body {
  font-family: ui-monospace, SFMono-Regular, Menlo, "Courier New", monospace;
  font-size: 1rem;
  line-height: 1.5;
  color: #222;
  background: #fff;
}
small, .muted, figcaption, .hint {
  font-size: 0.875rem;   /* 14px — the floor, not a suggestion */
  color: #444;
}
@media (prefers-color-scheme: dark) {
  body { color: #ddd; background: #121212; }
  small, .muted, figcaption, .hint { color: #aaa; }
}
```

Rules:

- **Monospace stack everywhere:** `ui-monospace, SFMono-Regular, Menlo,
  "Courier New", monospace`. No second typeface.
- **0.875rem (14px) is the minimum size for any text** — including
  hints, captions, table cells, consequence text, and footer links.
  Nothing renders smaller.
- **Color floor in light mode:** body text no lighter than `#222`;
  muted/secondary text no lighter than `#444`. No gray-on-gray
  de-emphasis below that floor.
- **Dark mode is explicit, not inherited:** an
  `@media (prefers-color-scheme: dark)` block overrides body and muted
  colors as above. Relying on UA defaults or `color-scheme` alone is
  non-conformant.

## 4. Sections in detail

Each maps to endpoints in `./SPEC.md` §5. The console never invents
endpoints.

### 4.1 Identity — `sessionStorage` only

Form: `API key` (`<input type="password">`, label "API key (eqk-…)").
On connect the console stores the key under `eq_sample_api_key` and
validates reachability by calling `GET /v1/samples/{id}` with a
known-invalid uuid, expecting a clean `404` (key valid, sample absent)
rather than `401`. A visible **Disconnect** control clears the key and
returns to pre-auth. The plaintext key is never re-rendered.

### 4.2 Context

A `<dl>` rendering the last sample id created in this session (from
memory, not storage) and its live status via `GET /v1/samples/{id}`,
plus the connected key's prefix (first 8 chars only). Sample exposes no
whoami endpoint; the console does not pretend otherwise.

### 4.3 Create a sample — `POST /v1/samples`

Form fields:

- `request` (`<textarea>`, JSON, required) — the prompt request,
  pre-filled with
  `{"model":"<alias>","messages":[{"role":"user","content":"..."}]}`.
  Hint text: "jobs-shaped request body, without specialist_id — sample
  stamps it per slot (SPEC §5.3)."
- `sources` (`<textarea>`, JSON array, required) — pre-filled with
  `["pool:3"]`. Hint text: "specialist uuids and/or pool:<n> entries;
  expansion order is candidate order."
- `deadline_ms` (number, optional) and `wait_budget_ms` (number,
  optional) with their SPEC §5.3 semantics as hint text
  ("wait_budget_ms: 0 = return 202 immediately").
- `idempotency_key` (string, optional) — sets the `Idempotency-Key`
  header.

Consequence text: "Posts one billable job per expanded slot to the jobs
service, billed to your key. Blocks up to the wait budget; returns 200
with all candidates, or 202 + poll URLs." The result region renders the
`200` results body or `202` pending envelope verbatim; on `202` the
console offers one-click "Inspect" / "Fetch results" follow-ups
pre-filled with the returned id. Errors (`409` idempotency conflict,
`422` source/shape rejection, `502`/`503` fan-out failure) render
verbatim into the `role="alert"` region.

### 4.4 Inspect a sample — `GET /v1/samples/{id}`

Input "Sample ID" (uuid) + button "Inspect sample". Renders the status
envelope as a `<dl>` (`status`, `created_at`, `deadline_at`,
`terminal_at`) plus a candidates `<table>`
(`caption="Candidates for sample {id}"`) with columns index / source /
specialist_id / job_id / status. Candidate statuses come live from the
API; the console adds no interpretation beyond a plain-text legend of
the SPEC §6 status meanings.

### 4.5 Results — `GET /v1/samples/{id}/results`

Input "Sample ID" + button "Fetch results for sample". On `200`,
renders:

- the candidates `<table>` (index / source / specialist_id / status /
  finish_reason / text excerpt), each row linking to a `<details>`
  block holding the candidate's full `result` JSON verbatim;
- the concatenated `text` in a `<pre>` labeled "Convenience format
  (`<ELOQUENT_BREAK>`-joined, positional)" with the SPEC §7.4
  delimiter-collision hazard quoted as adjacent hint text.

On `409` (sample not terminal) the console renders the
`{ "status": … }` body honestly with a "Re-check" affordance — it does
not auto-poll without the user/agent acting.

### 4.6 Cancel — `DELETE /v1/samples/{id}`

Input "Sample ID" + button "Cancel sample {id}". Consequence text:
"Cancels all non-terminal child jobs (best-effort) and marks the sample
cancelled. Delivered candidates are kept and remain readable; this stops
future spend, it does not refund or destroy completed work. Idempotent
on terminal samples." Renders the status summary or error verbatim.

### 4.7 Capabilities (machine map)

A static, screenshot-legible list of the exact endpoints the page calls
(method, path, what it does, whether it costs money / is destructive):

- `POST /v1/samples` — create + wait; **costs money** (one job per
  slot, billed downstream).
- `GET /v1/samples/{id}` — read sample status + per-candidate state.
- `GET /v1/samples/{id}/results` — read candidates (structured +
  concatenated). 409 until terminal.
- `DELETE /v1/samples/{id}` — cancel; destructive to pending work only.
- `GET /health` — liveness.

### 4.8 Discovery (machine endpoints, library-provided)

Links to `/llms.txt`, `/robots.txt`, `/sitemap.xml`, `/openapi.json`,
`/api/surfaces`, `/.well-known/agent.json`, `/.well-known/mcp.json` —
served by the `lib/surfaces` mount per `./SPEC.md` §9.

## 5. Files

```
src/web/agent/
  index.html     server-rendered semantic shell (served verbatim at /)
  app.js         progressive enhancement; one fetch wrapper per endpoint
```

- **No build step, no framework, no dependencies.** `app.js` is plain
  ESM, loaded `type="module"` from `/_agent/app.js`. The served asset
  is exactly the source.
- `index.html` is fully meaningful with JavaScript disabled: headings,
  labels, capability/discovery lists, and form markup are static HTML.
  JS only wires submits to `fetch`, renders JSON into the `aria-live`
  regions, and toggles the read-only/connected states.
- All styling is one small inline `<style>` block containing the §3.1
  typography baseline plus: high-contrast text, large targets, one
  obvious primary action per section, destructive actions visually
  distinct (border + the word "Cancel"), never color-only.

## 6. Machine-readable metadata

`<title>` and the single `<h1>` match the page's task
("Eloquent Sample — Candidate Response Console"); `<link
rel="canonical">`; `<meta name="robots" content="index,follow">`. An
HTML comment near the document top — visible-equivalent to the purpose
paragraph — points automated clients at the documented JSON endpoints
and the OpenAPI doc. No hidden visible text, no `aria-hidden` on
focusable content, no metadata that contradicts the visible page.

## 7. Out of scope for this site

- The JSON API, the sample lifecycle, fan-out and partial semantics —
  all `./SPEC.md`.
- Any OAuth gate (sample has none — §1.2).
- Human agent-steering, draft→commit ceremonies — `./web-human.md`
  (later milestone).
- Worker operations of any kind — workers talk to jobs, never to
  sample (`./SPEC.md` §4.1).
