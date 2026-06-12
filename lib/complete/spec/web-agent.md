# Agent Console — Website Spec

> **Banner — replacement service.** This file specifies the agent
> console for the NEW `complete` — the multi-model **synthesis
> orchestrator** (see `./SPEC.md`). The console currently shipping at
> `complete.eloquentanalytics.com/` is the **job board's** agent
> console; it moves to `lib/jobs` with the rename
> (`lib/jobs/spec/RENAME.md`) and is replaced by this one when the
> orchestrator build lands. Nothing here is implemented yet.

The root of the **agent-facing** complete website. This directory
(`src/web/agent/`) is the website: its `index.html` is served verbatim
at `GET /` for every visitor (no user-agent sniffing). Real browsers and
automated clients alike land here; humans follow the visible "Switch to
human view" link to `/app/`. Its `app.js` is served under
`/_agent/app.js`.

This spec governs the design of *this site*. The generic complete
surface (the synthesis API, the resolution/ranking logic, the audit
ledger) lives in `./SPEC.md`; the design principles this site optimizes
for live in `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`. Where the two
disagree about layout or copy — including paths (the generic doc
references `/agents`, but on this service the agent interface *is* `/`) —
this file wins for this site.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation against
complete** and is served at `/`. Its single job: let a coding agent or
browser agent — already holding an `eqk-…` key — submit a multi-model
synthesis completion, watch each candidate progress, see which model was
chosen as synthesizer, read the synthesized answer, and cancel a
completion in flight. It is a thin, honest shell over the API in
`./SPEC.md` §5.

Design stance, in priority order:

1. **One representation, three readers.** The page answers the same
   questions as rendered pixels, as semantic HTML, and as an
   accessibility tree. Never encode meaning only in icons, color,
   layout, or post-load JS state.
2. **Every control maps 1:1 to a documented JSON endpoint.** "Submit
   completion" calls exactly `POST /v1/chat/completions`. "Cancel
   completion" calls exactly `DELETE /v1/completions/{id}`. No hidden
   client state the API doesn't also expose.
3. **Verifiability over persuasion.** State what the service does, what
   each action will do, and that it **costs money downstream** (one job
   per candidate plus one synthesis job). No marketing.
4. **Tiered action safety.** Reads (inspect a completion, fetch results)
   are free and default. The one write — submit a completion — is
   explicit and carries visible consequence text naming the per-call
   cost shape. Cancel is destructive (stops spend, discards in-flight
   work) and is visually distinct.
5. **Make the synthesis legible.** The console's distinguishing job over
   a plain completion UI is showing the *shape of the synthesis*: the
   resolved source list, which source was peeled off as synthesizer, the
   per-candidate job states, and finally the one collapsed answer. An
   agent reading this page should understand that one prompt became N
   candidates plus one merge — not a single opaque call.

### 1.1 Auth gate

Complete does not expose Auth0 OIDC. The only auth path is the bearer
middleware in `./SPEC.md` §4: every `/v1/*` call requires
`Authorization: Bearer eqk-…` (or the master `ELOQUENT_API_KEY`).

This shell opens in one state — **pre-auth** — with a prominent "Connect
with API key" form. The key is held **in memory only** (`sessionStorage`
under `eq_complete_api_key`, so a tab reload does not lose it), never
written to the DOM after entry, never persisted to `localStorage`. There
is no session cookie and no OAuth handshake. A coding agent that launched
the page from a script can pre-set the key via `sessionStorage` outside
the form. A visible **Disconnect** control clears the key and returns the
page to pre-auth.

## 2. The four questions

Per `DESIGNING_WEB_PAGES_FOR_AGENTS.md`, the page answers four questions
quickly and redundantly, in source order, near the top of `<main>`:

- **What this is** — the `<h1>` and a one-line purpose paragraph: an
  OpenAI-compatible endpoint that fans one prompt out to several models
  and synthesizes one best answer.
- **What you can do here** — a "Next actions" capability list with anchor
  links: submit a synthesis completion, inspect one by id, fetch its
  results, cancel one.
- **What the current state is** — once connected, the context block
  (specialist id, the connected-as identity, recent completions the
  specialist is caller of, if a listing path exists).
- **What happens if you act** — `aria-describedby` consequence text on
  the submit and cancel controls, naming the downstream cost (N candidate
  jobs + 1 synthesis job) and the destructive nature of cancel.

## 3. Page structure (single document, server-rendered shell)

```
GET /                       agent index.html (this site)
  <header>
    <h1>                    "Eloquent Complete — Synthesis Console"
    purpose paragraph
    <nav aria-label="Primary">     in-page anchors + view toggle
  <main id="main">
    §Identity        (Connect-with-key form; Disconnect when connected)
    §Context         (dl: specialist id, connected-as) [post-auth]
    §Submit a completion        (POST /v1/chat/completions)
    §Inspect a completion       (GET /v1/completions/{id}, .../results, DELETE)
    §How synthesis works        (static explainer: list → rank → peel → fan-out → synthesize)
    §Capabilities               (the documented endpoints this page calls)
    §Discovery                  (links to library-provided machine endpoints)
  <footer>          "Switch to human view" → /app/, llms.txt, openapi
```

Rules (the account/jobs agent-console house rules):

- One `<h1>`; every section is a `<section aria-labelledby>` with an
  `<h2>`. Logical heading ranks, no skips.
- Native landmarks (`header`, `nav`, `main`, `footer`); the single `nav`
  is labeled `Primary`.
- Tabular data (candidate states, capabilities) uses real `<table>` with
  `<caption>`, `<thead>`, `<th scope="col">`. No icon-only row buttons.
- Every interactive element has a unique, descriptive accessible name
  stating effect ("Submit synthesis completion", "Inspect completion
  {id}", "Fetch results for {id}", "Cancel completion {id}"). No bare
  "Submit"/"Go"/"OK".
- Forms: `<label for>` above each field; format hints adjacent; required
  and invalid exposed via `required` / `aria-invalid`; no
  placeholder-as-label.
- Dynamic results render into a `role="status" aria-live="polite"`
  region with visible text; errors into `role="alert"`. Every API
  call's outcome — HTTP code and body — is announced and shown as text.
- A persistent **Read-only** session toggle (default on): while on, the
  submit and cancel controls are `disabled` with an announced reason; the
  agent must explicitly enable writes for the session. This is a client
  convenience, not a security boundary — the API is the boundary.

## 4. Sections in detail

Each maps to endpoints in `./SPEC.md`. The console never invents
endpoints.

### 4.1 Identity — `sessionStorage` only
Form: `API key` (`<input type="password">`, label "API key (eqk-…)") and
`specialist_id` (uuid — the UUID the key acts for, used to scope the
context block). On connect the console stores the key in `sessionStorage`
under `eq_complete_api_key`, renders the connected state, and never
re-renders the plaintext after submit. **Disconnect** clears it.

### 4.2 Context — "whoami" via probe
There is no `GET /v1/admin/whoami` on complete. The console renders a
`<dl>` from what it has: the `specialist_id` the user supplied at
connect, and a reachability check by calling
`GET /v1/completions/{known-invalid-uuid}` (expecting a clean `404`, not
a `401`, to confirm the key authenticates). A recent-completions listing
is rendered only if a listing path exists; until one ships, the section
renders "—" and labels it "endpoint TBD" with a link to the follow-up.

### 4.3 Submit a completion — `POST /v1/chat/completions`
Form fields:
- `model` (string, required) — labeled "Model list (comma-separated
  specialist ids and/or pool:n)". Hint text adjacent: "Two or more
  entries fan out to candidates and synthesize; a single entry uses that
  model as the synthesizer and auto-adds two catalog draws. Example:
  `<uuid-a>,<uuid-b>,pool:2`."
- `messages` (`<textarea>`, JSON) — pre-filled with
  `[{"role":"user","content":"..."}]`.
- `temperature`, `max_tokens` (optional numbers) — passed through to
  candidates.
- `deadline_ms`, `wait_budget_ms` (optional integers) — with hint text
  that `wait_budget_ms: 0` means return `202` immediately.
- `idempotency_key` (string, optional) — sets the `Idempotency-Key`
  header.

Consequence text (`aria-describedby`): "Fans this prompt out to every
resolved source, ranks them, uses the strongest as the synthesizer, and
returns one synthesized answer. **Costs money downstream:** one job per
candidate plus one synthesis job. Blocks for up to the wait budget, then
returns 202 + a completion id to poll."

Result rendering into a `role="status" aria-live="polite"` region:
- `200` → show the synthesized OpenAI-shaped completion verbatim, and
  surface the `x-eq-completion-id` and `x-eq-synthesizer-id` response
  headers as labeled text so the agent can see which model synthesized.
- `202` → show the pending envelope (`id`, `status`, `status_url`,
  `results_url`, `retry_after_ms`) verbatim, with the completion id
  echoed into the §4.4 inspect form for one-click follow-up.
- Errors → render the OpenAI error envelope verbatim into a
  `role="alert"` region (a `422` resolution failure, a `502`
  all-candidates-failed or synthesis-failed, a `503` dependency-down).

### 4.4 Inspect a completion — `GET /v1/completions/{id}`, `.../results`, `DELETE`
Input field "Completion ID" (uuid) + "Inspect" button →
`GET /v1/completions/{id}`. Renders a `<dl>` (status, created_at,
deadline_at, terminal_at) plus two tables:
- A **synthesizer** row: specialist id, job id, live job status.
- A **candidates** `<table>` (`caption="Candidates for {id}"`,
  columns: index, source, specialist id, job id, live status) — one row
  per slot, in slot order, including failed/expired/unposted slots, so
  positional correspondence is visible.

Two follow-on buttons:
- **Fetch results for {id}** → `GET /v1/completions/{id}/results`. On a
  terminal completion shows the synthesized `answer` (200) and the
  per-candidate array with each candidate's `text`, `status`, and
  `used_in_synthesis` flag; on a non-terminal completion shows the
  `409 { status }` body as text.
- **Cancel completion {id}** → `DELETE /v1/completions/{id}` with
  consequence text "Cancels every non-terminal candidate job and the
  synthesis job if posted. Stops future spend; already-delivered
  candidates and a completed synthesis are kept. Idempotent on a row
  already terminal." Renders the `{ status, children_cancelled,
  children_unreached }` response or error. This control is visually
  distinct (border + the word "Cancel"), never color-only.

### 4.5 How synthesis works (static explainer)
A static, screenshot-legible ordered list mirroring `./SPEC.md` §1 and
§6, so an agent understands the cost/behavior model before submitting:
resolve the model list → rank by catalog quality → peel the strongest
off as synthesizer → fan one job per remaining source out to the job
board → wait for candidates → post one synthesis job presenting the
candidates → return the merged answer. One line each; no JS dependency.

### 4.6 Capabilities (machine map)
A static `<table>` of the exact endpoints the page calls (method, path,
what it does, whether it costs money / is destructive) — the operational
completeness signal agents reward. The minimum set:

- `POST /v1/chat/completions` — submit a synthesis completion; costs
  money downstream (N candidate jobs + 1 synthesis job).
- `GET /v1/completions/{id}` — read completion + per-candidate status.
- `GET /v1/completions/{id}/results` — read the synthesized answer +
  candidate bodies.
- `DELETE /v1/completions/{id}` — cancel (destructive: stops spend).

### 4.7 Discovery (machine endpoints, library-provided)
The console links to the conventional discovery paths served by
`lib/surfaces` (§10 of `./SPEC.md`): `/llms.txt`, `/robots.txt`,
`/sitemap.xml`, `/openapi.json`, `/api/surfaces`,
`/.well-known/agent.json`, `/.well-known/mcp.json`. The visible content
of the console does not depend on them resolving.

## 5. Files

```
src/web/agent/
  index.html     server-rendered semantic shell (served verbatim at /)
  app.js         progressive enhancement; one fetch wrapper per endpoint
```

- **No build step, no framework, no dependencies.** `app.js` is plain
  ESM, loaded `type="module"` from `/_agent/app.js`. The served asset is
  exactly the source.
- `index.html` is fully meaningful with JavaScript disabled: headings,
  labels, the explainer/capability/discovery lists, and form markup are
  all static HTML. JS only wires submits to `fetch`, renders JSON
  responses into the `aria-live` regions, polls a `202` completion's
  `status_url`, and toggles the read-only/connected states.

## 6. Typography and color (normative)

All styling is a small inline `<style>` block. The console is a
monospace, high-contrast, accessibility-first surface; these values are
normative, not suggestions:

- **Font family** (every text element, including form controls and
  tables): `ui-monospace, SFMono-Regular, Menlo, "Courier New",
  monospace`.
- **Minimum size:** `0.875rem` (14px) for **all** text. Nothing — not
  hints, not captions, not footnotes, not table cells — renders smaller
  than 14px. Body and primary controls may be larger.
- **Light scheme (default):** body text `#222` on background `#fff`. Any
  muted/secondary text is **no lighter than `#444`** (the contrast floor:
  `#444` on `#fff` is ~9.7:1, comfortably past WCAG AA's 4.5:1; nothing
  lighter than `#444` is permitted for text).
- **Dark scheme:** an **explicit** `@media (prefers-color-scheme: dark)`
  block overrides colors — body text `#eee` on background `#111`, muted
  text no lighter than `#bbb` (≥ 4.5:1 on `#111`). The page MUST ship
  its own dark palette; it MUST NOT rely on the browser's automatic
  inversion of a light-only stylesheet (auto-inversion mangles contrast
  and is not a conformant accessibility path).
- High-contrast focus indicators on every interactive element (visible
  `:focus-visible` outline, not color-only); large tap targets; one
  obvious primary action per section; destructive actions (Cancel) made
  distinct by border + the literal word "Cancel", never by color alone.

## 7. Machine-readable metadata

The page carries a `<title>` and a single `<h1>` matching its task
("Eloquent Complete — Synthesis Console"), a `<link rel="canonical">`,
and `<meta name="robots" content="index,follow">`. An HTML comment near
the document top — visible-equivalent to the console's purpose paragraph
— points automated clients at the documented JSON endpoints and the
OpenAPI doc. No hidden visible text, no `aria-hidden` on focusable
content. The console must not emit metadata that contradicts the visible
page (the visible-equivalence rule). When `lib/surfaces` is wired in,
JSON-LD `SoftwareApplication`, `llms.txt`, the A2A/MCP cards, and OpenAPI
passthrough are produced from the §10 `ServiceProfile`.

## 8. Out of scope for this site

- The JSON API itself, the resolution/ranking logic, the synthesis
  prompt, the audit ledger, the sweeper — all in `./SPEC.md`.
- The OAuth gate (complete has none — see §1.1).
- The raw-candidate fan product — that is `sample`'s console, not this
  one. This page surfaces candidate *state* for transparency but its
  product is the one synthesized answer.
- Step-up auth, draft→commit ceremonies, and human agent-steering —
  those belong to `./web-human.md`.
- Provider routing, model metadata, billing math — owned by workers,
  `models`, and `account` respectively (see `./SPEC.md` §1.2).
</content>
