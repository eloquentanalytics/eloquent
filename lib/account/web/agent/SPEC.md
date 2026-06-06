# Agent Console — Website Spec

The root of the **agent-facing** account website. This directory (`web/agent/`)
is the website: its `index.html` is served verbatim at `GET /` whenever the
homepage view resolves to *agent* (bots, coding agents, unknown clients, or an
explicit `?view=agent` / `/agents`). Its assets are served under `/_agent/*`.

This spec governs the design of *this site*. The generic account surface (data
model, API, billing) lives in `../../SPEC.md`; the design principles this site
optimizes for live in `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`. Where the two
disagree about layout or copy, this file wins for this site.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation** (`/agents`). Its
single job: let a coding agent or browser agent operate an Eloquent account —
read balance and usage, manage API keys, inspect the audit log, set spend caps,
and fund the balance — with the least possible ambiguity.

Design stance, in priority order:

1. **One representation, three readers.** The page must answer the same
   questions as rendered pixels, as semantic HTML, and as an accessibility tree.
   Never encode meaning only in icons, color, layout, or post-load JS state.
2. **Every control maps 1:1 to a documented JSON endpoint.** A button labeled
   "Revoke key" calls exactly `DELETE /api/specialists/:id/keys/:keyId`. The
   page is a thin, honest shell over the API in `../../SPEC.md` §6. There is no
   hidden client state that the API doesn't also expose.
3. **Verifiability over persuasion.** State what the service does, when to use
   it, when not to, what it costs, and what each action will do. No marketing.
4. **Tiered action safety.** Read actions are free and default. Writes are
   explicit. Destructive/expensive actions (revoke key, set caps, deposit) carry
   visible consequence text adjacent to the control.

This site does **not** re-implement anything the `eloquentsurfaces` library
provides. Discovery (`robots.txt`, `sitemap.xml`, `llms.txt`), the A2A/MCP
cards, OAuth discovery, the `/api/surfaces` catalog, `/api/openapi`,
`link_headers`, view resolution, and static serving all come from the library
(see `../../SPEC.md` §13.1). The console only links to them.

## 2. The four questions

Per `DESIGNING_WEB_PAGES_FOR_AGENTS.md`, the page answers four questions
quickly and redundantly, in source order, near the top of `<main>`:

- **What this is** — the `<h1>` and a one-line purpose paragraph.
- **What you can do here** — a "Next actions" / capability list with anchor
  links to each section.
- **What the current state is** — once authenticated, the context block
  (specialist id, owner/agent kind, disabled?, balance, held, 30-day usage).
- **What happens if you act** — consequence text (`aria-describedby`) on every
  write button.

## 3. Authentication model

The account API authenticates with a bearer API key (`eqk-…`, `../../SPEC.md`
§4–5). The console therefore opens with a single **Connect** form:

- `API key` (`<input type="password">`, label "API key (eqk-…)").
- `Specialist ID` (`<input>`, the UUID the key acts for — owner or agent).

On connect the console calls `GET /api/specialists/:id` to validate and to learn
the row's kind (`ownerId` null ⇒ owner). The key is held **in memory only**
(`sessionStorage`), never written to the DOM after entry, never logged. A
visible "Disconnect" control clears it. The console never persists the key to
`localStorage`.

There is no OAuth/session login here — that is the human site's concern. An
agent that holds a key is already the trust boundary the API enforces.

## 4. Page structure (single document, server-rendered shell)

```
GET /                       agent index.html (this site)
  <header>
    <h1>                    "Eloquent Account — Agent Console"
    purpose paragraph
    <nav aria-label="Primary">     in-page anchors + view toggle + discovery
  <main id="main">
    §Connect       (form: api key + specialist id)        [pre-auth]
    §Context       (dl: id, kind, status, email)          [post-auth]
    §Balance       (balance / held / 30-day usage; Deposit)
    §API keys      (table of keys + Create + Revoke)
    §Spend caps    (form: daily / monthly / lifetime)
    §Audit log     (table, paginated by ?before cursor)
    §Capabilities  (the documented endpoints this page calls)
    §Discovery     (links to library-provided machine endpoints)
  <footer>         link to human view, llms.txt, openapi
```

Rules:

- One `<h1>`; every section is a `<section aria-labelledby>` with an `<h2>`.
  Logical heading ranks, no skips.
- Native landmarks (`header`, `nav`, `main`, `footer`); the single `nav` is
  labeled `Primary`.
- Tabular data (keys, usage, audit) uses real `<table>` with `<caption>`,
  `<thead>`, `<th scope="col">`. No icon-only row buttons.
- Every interactive element has a unique, descriptive accessible name stating
  destination or effect ("Create API key", "Revoke key eqk-AbCd", "Set spend
  caps"). No bare "Submit"/"Go"/"OK".
- Forms: `<label for>` above each field; format hints adjacent; required and
  invalid exposed via `required` / `aria-invalid`; no placeholder-as-label.
- Dynamic results render into a `role="status" aria-live="polite"` region with
  visible text; errors into `role="alert"`. Every API call's outcome is
  announced and shown as text.
- A persistent "agent-safe" affordance: a session **Read-only** toggle
  (default on). While on, write controls are `disabled` with an announced
  reason; the agent must explicitly enable writes for the session. This is a
  client convenience, not a security boundary — the API is the boundary.

## 5. Sections in detail

Each maps to endpoints in `../../SPEC.md`. The console never invents endpoints.

### 5.1 Context — `GET /api/specialists/:id`
Renders a `<dl>`: `id`, kind (`owner`/`agent` from `ownerId`), `email`,
`disabledAt` (shown as "Active" / "Disabled <ts>"), `createdAt`. This is the
"current state" answer; it loads immediately on connect.

### 5.2 Balance & deposit — `GET /api/billing/balance/:id`, `POST /api/deposit`
Three labeled figures: **Available** (`balance` string), **Held**
(`held_cents`), **Usage, last 30 days** (`usage_cents`). The deposit control is
the x402 flow (`POST /api/deposit`, `../../SPEC.md` §6.6): an `amount_usd` field
with consequence text "Funds the billing-root balance via on-chain USDC
(x402). Service fee applies." The console surfaces the `402` paywall JSON
verbatim for the agent to act on; it does not attempt to sign payments.

### 5.3 API keys — `GET/POST /api/specialists/:id/keys`, `DELETE …/:keyId`
A table (`caption="API keys"`) of `keyPrefix`, `label`, `createdAt`,
`lastUsedAt`, `expiresAt`, status (active/revoked/expired computed from the
record). Row action: **Revoke key {prefix}** with adjacent consequence text
("Immediately invalidates this key; in-flight clients using it will start
failing auth."). Create form: `label`, optional `expires_in_seconds` (hint
"≥ 10; omit for non-expiring"). On create, the plaintext is shown **once** in an
`role="alert"` block with the spec warning, plus a copy affordance; it is never
re-rendered.

### 5.4 Spend caps — `PATCH /api/specialists/:id/limits`
Three fields (`daily_cap_cents`, `monthly_cap_cents`, `lifetime_cap_cents`),
each with the explicit semantics: empty = unchanged, the literal word `null` (or
a clear "Clear" control) = remove cap, a non-negative integer = set. Consequence
text explains caps reject usage/holds once exceeded (`../../SPEC.md` §7.3/§7.5).
The console honors the rule that an agent acting on itself cannot change its own
caps — if the connected row is an agent and targets itself, the form is disabled
with the explanation from §6.4.

### 5.5 Audit log — `GET /api/specialists/:id/audit`
Table (`caption="Audit log"`) of `createdAt`, `eventType`, `actorSpecialistId`,
`targetSpecialistId`, compact `metadata`. Paginated with the spec's `before`
cursor and `limit`; a "Load older" button uses `next_before`. Optional
`event_type` filter as a labeled `<select multiple>`.

### 5.6 Capabilities & discovery (machine map)
A static, screenshot-legible list of the exact endpoints the page calls (method,
path, what it does, whether it costs money / is destructive) — the "operational
completeness" signal agents reward. The discovery list links to the
library-provided endpoints (`/api/surfaces`, `/api/openapi`, `/llms.txt`,
`/.well-known/*`) rather than duplicating them.

## 6. Files

```
web/agent/
  SPEC.md        this file (website root spec)
  index.html     server-rendered semantic shell (served at / for agents)
  app.js         progressive enhancement; one fetch wrapper per endpoint
```

- **No build step, no framework, no dependencies.** `app.js` is plain ESM,
  loaded `type="module"` from `/_agent/app.js`. The served asset is exactly the
  source.
- `index.html` is fully meaningful with JavaScript disabled: headings, labels,
  the capability/discovery lists, and form markup are all static HTML. JS only
  wires submits to `fetch`, renders JSON responses into the `aria-live` regions,
  and toggles the read-only/connected states.
- All styling is a small inline `<style>` block: high-contrast text, large
  targets, monospace, one obvious primary action per section, destructive
  actions visually distinct (border + word "Revoke"/"Clear"), never color-only.

## 7. Machine-readable metadata (delegated)

The page carries a `<title>` and a single `<h1>` that match its task, a
`<link rel="canonical">`, and `<meta name="robots" content="index,follow">`.
Everything else machine-facing — JSON-LD `SoftwareApplication`, `llms.txt`, the
A2A/MCP cards, OpenAPI, the surface catalog — is produced by `eloquentsurfaces`
from the service `ServiceProfile` (see `../../SPEC.md` §13.1). The console must
not emit metadata that contradicts the visible page (visible-equivalence rule).

## 8. Out of scope for this site

- The JSON API itself, billing math, the internal gate, webhooks — all in
  `../../SPEC.md`.
- Discovery endpoints, the catalog, cards, static serving, view resolution —
  all imported from `eloquentsurfaces`.
- Human sign-in, step-up auth, agent-steering/deflection — those belong to
  `web/human/SPEC.md`.
- Signing x402 payments on-chain (the agent's wallet does that; the console only
  relays the paywall and the result).
