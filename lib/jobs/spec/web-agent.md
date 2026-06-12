# Agent Console — Website Spec

The root of the **agent-facing** jobs website. This directory
(`src/web/agent/`) is the website: its `index.html` is served verbatim at
`GET /` for every visitor (no user-agent sniffing). Real browsers and
automated clients alike land here; humans follow the visible "Switch to
human view" link to `/app/`. Its `app.js` is served under `/_agent/app.js`.

This spec governs the design of *this site*. The generic jobs surface
(API, job board, audit ledger) lives in `./SPEC.md`; the design principles
this site optimizes for live in `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`.
Where the two disagree about layout or copy — including paths (the generic
doc references `/agents`, but on this service the agent interface *is*
`/`) — this file wins for this site.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation against
the jobs board** and is served at `/`. Its single job: let a coding agent or
browser agent — already in possession of an `eqk-…` key — operate the
jobs job board with the least possible ambiguity. Submit a chat
completion, inspect a job by ID, fetch the next pending job (for a worker),
manage API keys.

Design stance, in priority order:

1. **One representation, three readers.** The page must answer the same
   questions as rendered pixels, as semantic HTML, and as an accessibility
   tree. Never encode meaning only in icons, color, layout, or post-load
   JS state.
2. **Every control maps 1:1 to a documented JSON endpoint.** A button
   labeled "Fetch next job" calls exactly `POST /v1/jobs/next`. The page
   is a thin, honest shell over the API in `./SPEC.md` §5. There is no
   hidden client state that the API doesn't also expose.
3. **Verifiability over persuasion.** State what the service does, what
   each action will do, and how much (if anything) it costs. No
   marketing.
4. **Tiered action safety.** Read actions are free and default. Writes
   are explicit. Destructive or money-spending actions (submit a
   completion, deliver a result, cancel a job, revoke a key) carry
   visible consequence text adjacent to the control.

This site does not own discovery surfaces (`llms.txt`, `sitemap.xml`,
A2A/MCP cards, OpenAPI passthrough, `Link rel=alternate` headers). The
intent is that those come from `lib/surfaces` as they do for account, but
jobs does not yet depend on the surfaces library. Until that wiring
lands (§8), this site links to the conventional surface paths and accepts
that they may 404; the visible content of the console does not depend on
them.

### 1.2 Auth gate

Jobs does not currently expose Auth0 OIDC. The only auth path is the
bearer middleware in `./SPEC.md` §4.1: every `/v1/*` call requires
`Authorization: Bearer eqk-…` (or the master `ELOQUENT_API_KEY`).

This shell therefore opens in one state — **pre-auth** — with a prominent
"Connect with API key" form. The key is held **in memory only**
(`sessionStorage` so a tab reload doesn't lose it), never written to the
DOM after entry, never persisted to `localStorage`. There is no session
cookie, no OAuth handshake, no `/api/auth/me` analog. A coding agent that
launched the page from a script can also pre-set the key via
`sessionStorage` outside the form.

If jobs grows an OAuth integration later (mirroring `lib/account/spec/SPEC.md`
§13.5), the connect form can be reduced to a fallback the way account's
agent console does it — see `lib/account/spec/web-agent.md` §3 for the
target shape.

## 2. The four questions

Per `DESIGNING_WEB_PAGES_FOR_AGENTS.md`, the page answers four questions
quickly and redundantly, in source order, near the top of `<main>`:

- **What this is** — the `<h1>` and a one-line purpose paragraph.
- **What you can do here** — a "Next actions" / capability list with
  anchor links to each section.
- **What the current state is** — once connected, the context block
  (specialist id, queue depth, recent jobs the specialist is caller of).
- **What happens if you act** — `aria-describedby` consequence text on
  every write button (submit a job, deliver a result, cancel, release,
  revoke a key).

## 3. Page structure (single document, server-rendered shell)

```
GET /                       agent index.html (this site)
  <header>
    <h1>                    "Eloquent Jobs — Job Board Console"
    purpose paragraph
    <nav aria-label="Primary">     in-page anchors + view toggle
  <main id="main">
    §Identity      (Connect-with-key form; Disconnect when connected)
    §Context       (dl: specialist id, queue depth, recent caller jobs) [post-auth]
    §Submit a chat completion   (POST /v1/chat/completions)
    §Recent jobs               (GET /v1/jobs/{id}, GET .../result, DELETE)
    §Worker controls           (POST /v1/jobs/next, heartbeat, result, release)
    §API keys                  (table + Create + Revoke)
    §Capabilities              (the documented endpoints this page calls)
    §Discovery                 (links to library-provided machine endpoints)
  <footer>         "Switch to human view" → /app/, llms.txt, openapi
```

Rules:

- One `<h1>`; every section is a `<section aria-labelledby>` with an
  `<h2>`. Logical heading ranks, no skips.
- Native landmarks (`header`, `nav`, `main`, `footer`); the single `nav`
  is labeled `Primary`.
- Tabular data (jobs, keys, capabilities) uses real `<table>` with
  `<caption>`, `<thead>`, `<th scope="col">`. No icon-only row buttons.
- Every interactive element has a unique, descriptive accessible name
  stating destination or effect ("Submit chat completion", "Fetch next
  job", "Cancel job {id}", "Revoke key {prefix}"). No bare
  "Submit"/"Go"/"OK".
- Forms: `<label for>` above each field; format hints adjacent; required
  and invalid exposed via `required` / `aria-invalid`; no
  placeholder-as-label.
- Dynamic results render into a `role="status" aria-live="polite"` region
  with visible text; errors into `role="alert"`. Every API call's
  outcome — including HTTP code and body — is announced and shown as
  text.
- A persistent "agent-safe" affordance: a session **Read-only** toggle
  (default on). While on, write controls are `disabled` with an
  announced reason; the agent must explicitly enable writes for the
  session. This is a client convenience, not a security boundary — the
  API is the boundary.

## 4. Sections in detail

Each maps to endpoints in `./SPEC.md`. The console never invents
endpoints.

### 4.1 Identity — `sessionStorage` only
Form: `API key` (`<input type="password">`, label "API key (eqk-…)").
On connect the console stores the key in `sessionStorage` under
`eq_jobs_api_key`, decodes nothing, calls `GET /v1/jobs?caller_specialist_id=<self>&limit=1`
as a no-op validate (see §4.2), and renders the connected state. A visible
**Disconnect** control clears the key and returns the page to pre-auth.
The console never persists the key to `localStorage` and never re-renders
the plaintext after the form is submitted.

### 4.2 Context — "whoami" via probe

There is no `GET /v1/admin/whoami` endpoint on jobs today. The console
infers identity by probing: it asks the user for a `specialist_id` at
connect time (the UUID the key acts for) and confirms reachability by
calling `GET /v1/jobs/{id}` against a known-invalid id (expecting a
clean `404`, not a `401`). Renders a `<dl>`: specialist id, "kind" (the
spec §4.2 column does not yet exist in account; rendered as "unknown"),
pending queue depth, in-progress queue depth.

The two depth figures use whichever read paths are available. Today
jobs exposes no `GET /v1/jobs?...` listing endpoint (only
`GET /v1/jobs/{id}` per `./SPEC.md` §5.8), so v1 of this shell renders
the depth fields as `—` and labels them "endpoint TBD" with a link to the
follow-up task. The shell stays useful (submit/inspect/worker controls
all work); the depth fields fill in once §5.11 / a queue-summary endpoint
lands.

### 4.3 Submit a chat completion — `POST /v1/chat/completions`
Form fields:
- `specialist_id` (uuid, required) — the worker specialist this job is
  bound to (§5.3.2 of SPEC.md).
- `model` (string, required) — model alias.
- `messages` (`<textarea>`, JSON) — pre-filled with
  `[{"role":"user","content":"..."}]`.
- `idempotency_key` (string, optional) — sets the `Idempotency-Key` header.

Consequence text: "Submits a job bound to the given specialist; blocks
for up to the wait budget for delivery, then returns 202 + pending
envelope for poll." Result renders into a `role="status" aria-live="polite"`
region showing either the OpenAI-shaped response (`200`) or the pending
envelope (`202`) verbatim. Errors render the OpenAI error envelope
verbatim into a `role="alert"` region.

### 4.4 Recent jobs — `GET /v1/jobs/{id}`, `GET .../result`, `DELETE /v1/jobs/{id}`
Input field "Job ID" (uuid) + "Inspect" button → `GET /v1/jobs/{id}`.
Renders `status`, `claim_expires_at`, `deadline_at`, `created_at`,
`claimed_at` into a `<dl>` with caption "Job {id}". Two follow-on
buttons:
- **Fetch result** → `GET /v1/jobs/{id}/result`. Shows the
  delivered body (200), an error envelope (502/504), or
  `{ status: "pending" | "in_progress" | "cancelled" }` (409) as text.
- **Cancel job {id}** → `DELETE /v1/jobs/{id}` with consequence text
  "Idempotent on terminal rows; cancels pending / in_progress otherwise.
  In-flight worker inference will not be aborted but the result will be
  discarded." Renders the `{ id, status }` response or error.

### 4.5 Worker controls — `POST /v1/jobs/next`, `.../heartbeat`, `.../result`, `.../release`
A row of four sub-forms, only visible when the read-only toggle is off
**and** the user has acknowledged that the connected specialist is a
worker. Per `./SPEC.md` §4.3 the row's bound `specialist_id` is the only
permitted writer for heartbeat/result/release; the console does not
client-side enforce this (the API does and surfaces 409 honestly).

- **Fetch next pending job** → `POST /v1/jobs/next` (no body).
  Consequence text: "If a pending job is bound to your specialist,
  atomically claims it (status → in_progress) and returns its
  `request` + `claim_expires_at`. Otherwise 204."
- **Heartbeat** + `job_id` → `POST /v1/jobs/{id}/heartbeat`.
  Consequence text: "Extends the lease to now + CLAIM_WINDOW_MS. 409 if
  the row is no longer bound to your specialist or has gone terminal."
- **Deliver result** + `job_id` + `result` (`<textarea>`, JSON) →
  `POST /v1/jobs/{id}/result` with `{ result }`. Consequence text:
  "Marks the job `delivered`. Caller's long-poll unblocks. Idempotent
  on a row already in `delivered`."
- **Release claim** + `job_id` + `reason` →
  `POST /v1/jobs/{id}/release`. Consequence text: "Returns the row to
  `pending` so it can be claimed again (by the same specialist, since
  binding is sticky). Use when you cannot complete the work."

Each posts to its endpoint and renders the response into a per-form
live-region.

### 4.6 API keys — `GET /v1/admin/keys`, `POST /v1/admin/keys`, `DELETE /v1/admin/keys/{id}`
A table (`caption="API keys (admin-scoped)"`) of `id`, `label`,
`createdAt`, `lastUsedAt`, status (active/revoked computed from
`revoked`). The admin routes require the master key per `./SPEC.md`
§4.3; for non-master callers the table simply renders the 401 envelope
honestly with a note that key listing is master-only on jobs today.

Create form: `label`. On create the plaintext is shown **once** in a
`role="alert"` block with the spec warning, plus a copy affordance; it is
never re-rendered.

Revoke action: per-row button "Revoke key {prefix}" → `DELETE /v1/admin/keys/{id}`.
**Honest TBD:** the current implementation returns `404` for revoke
because the upstream account delegation is not wired (see follow-up
task 34 / similar). The console renders the 404 verbatim rather than
pretending revoke worked.

### 4.7 Capabilities (machine map)
A static, screenshot-legible list of the exact endpoints the page calls
(method, path, what it does, whether it costs money / is destructive) —
the "operational completeness" signal agents reward. The minimum set:

- `POST /v1/chat/completions` — submit + block; costs money downstream.
- `POST /v1/jobs` — async submit; same.
- `GET /v1/jobs/{id}` — read job status.
- `GET /v1/jobs/{id}/result` — read finished body.
- `DELETE /v1/jobs/{id}` — cancel.
- `POST /v1/jobs/next` — worker fetch.
- `POST /v1/jobs/{id}/heartbeat` — worker keepalive.
- `POST /v1/jobs/{id}/result` — worker deliver.
- `POST /v1/jobs/{id}/release` — worker abandon.
- `GET /v1/admin/keys`, `POST /v1/admin/keys`, `DELETE /v1/admin/keys/{id}`
  — admin key CRUD (master-only).

### 4.8 Discovery (machine endpoints, library-provided)
The console links to the conventional discovery paths. Until
`lib/surfaces` is wired into jobs (§8) these may 404; the visible
content of the console does not depend on them.

- `/llms.txt`, `/robots.txt`, `/sitemap.xml`.
- `/openapi.json` (already served by `OpenAPIHono.doc()`).
- `/api/surfaces` (TBD).
- `/.well-known/agent.json` (A2A card, TBD).
- `/.well-known/mcp.json` (MCP card, TBD).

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
  labels, the capability/discovery lists, and form markup are all static
  HTML. JS only wires submits to `fetch`, renders JSON responses into
  the `aria-live` regions, and toggles the read-only/connected states.
- All styling is a small inline `<style>` block: high-contrast text,
  large targets, monospace, one obvious primary action per section,
  destructive actions visually distinct (border + word "Cancel" /
  "Revoke" / "Release"), never color-only.

### 5.1 Typography and contrast floor

These are hard gates on the inline `<style>` block, not suggestions.
They exist because agent screenshots are routinely downscaled and
because operators read this console in dark rooms.

- **Monospace stack.** All text — headings, body, labels, table cells,
  consequence text — renders in the monospace stack:
  `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono",
  monospace`. No proportional face anywhere on the page; JSON payloads,
  UUIDs, and prose align in the same grid.
- **0.875rem minimum.** No text smaller than `0.875rem` (14px at the
  default root size), including format hints, consequence text, table
  captions, and footer links. There is no "fine print" tier.
- **Contrast floor.** In light mode, primary text is `#222` or darker
  on the page background; secondary text (hints, captions, timestamps)
  is `#444` or darker. Nothing informative may be lighter than `#444`.
  Disabled controls may drop below the floor only if their disabled
  state is also conveyed by the `disabled` attribute and adjacent text.
- **Explicit dark-mode overrides.** The stylesheet ships an explicit
  `@media (prefers-color-scheme: dark)` block that inverts deliberately
  (dark background, light text meeting the same WCAG-AA contrast
  ratios). Never rely on user-agent default colors or partial
  inversion — every color declared in light mode has a declared
  dark-mode counterpart, so no light-mode color silently survives onto
  a dark background.

## 6. Machine-readable metadata

The page carries a `<title>` and a single `<h1>` that match its task, a
`<link rel="canonical">`, and `<meta name="robots" content="index,follow">`.
An HTML comment near the document top — visible-equivalent to the
console's purpose paragraph — points automated clients at the documented
JSON endpoints and the OpenAPI doc. There is no hidden visible text and
no `aria-hidden` on focusable content. The console must not emit
metadata that contradicts the visible page (visible-equivalence rule).

When `lib/surfaces` is wired in, JSON-LD `SoftwareApplication`,
`llms.txt`, the A2A/MCP cards, and OpenAPI passthrough will all be
produced from a `ServiceProfile` (mirroring `lib/account/src/web/profile.ts`).
For v1 those surfaces ship as the conventional links in §4.8 only.

## 7. Out of scope for this site

- The JSON API itself, the job state machine, the audit ledger, the
  sweeper — all in `./SPEC.md`.
- The OAuth gate (jobs does not have one yet — see §1.2).
- Step-up auth, draft→commit ceremonies, and human agent-steering —
  those belong to `./web-human.md`.
- Provider routing, model metadata, billing math — owned by workers
  and `account` respectively (see `./SPEC.md` §1.1).

## 8. Follow-ups surfaced by this site

The work to author this shell exposed gaps in the underlying surface
that are tracked separately rather than fixed here:

- **Surfaces-library wiring.** Jobs does not yet depend on
  `lib/surfaces`; the discovery section links to conventional paths
  that 404 today. Tracked as a separate task.
- **Queue-depth summary endpoint.** `./SPEC.md` §5.8 only exposes
  per-id status reads; the context section's depth figures cannot be
  populated until a summary route lands (task 34, `GET /v1/admin/jobs`,
  is the closest in flight).
- **Worker `kind` discriminator.** `./SPEC.md` §4.2 marks the
  account-side `kind` column as a separate spec change (task 36); the
  console renders "kind: unknown" until it lands.
- **Admin keys revoke.** `DELETE /v1/admin/keys/{id}` currently returns
  404 because the account-side delegation is not wired; the console
  renders the 404 honestly.
