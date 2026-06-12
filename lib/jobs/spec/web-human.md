# Human Dashboard — Website Spec

The root of the **human-facing** jobs website. This directory
(`src/web/human/`) is the website: its `index.html` is served at
`GET /app/` (and `GET /app/*` for client-side routes) by the jobs
process's own static handler. Real browsers that visit `/` get the agent
console; the agent homepage steers humans here via a visible "Switch to
human view" link to `/app/`. Its assets are served at `/app/<file>` from
this same static mount.

This spec governs the design of *this site*. The generic jobs
surface lives in `./SPEC.md`; the design strategy this site implements
lives in `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`. Where the two
disagree about layout or copy for this site — including paths (the
generic doc references `/agents`, but on this service the agent
interface is `/`) — this file wins.

---

## 1. Purpose and stance

A polished, accessible **operator dashboard** for jobs: system
health, recent jobs by status, queue depth by specialist, the audit
ledger, the trace buffer, and an operational view of stuck-bound jobs.

This dashboard is **operator-oriented**, not customer-facing.
Customer-facing settings (spend caps, billing, credit balance, API-key
self-service) belong on the account dashboard at
`https://account.eloquentanalytics.com/app/`. The jobs human
dashboard's job is observability — what is the queue doing, what just
went wrong, where are workers stranded — not customer self-service. The
shape of the surface reflects that scope: read-heavy, dense tables, a
trace inspector, a small set of operator escape hatches behind a
confirm step.

This shell implements **Strategy 2 — Hybrid steering** from
`DESIGNING_WEB_PAGES_FOR_HUMANS.md`:

1. **Humans first.** The page is more legible, more accessible, and
   more honest than the agent console — never sabotaged for anti-bot
   reasons. WCAG 2.2 AA is a hard gate; the accessibility tree is
   never polluted, no hidden/contradictory text, no cloaking.
2. **Agents are steered, not trapped.** Make `/` (the agent console)
   the path of least resistance via clean, standards-based signals —
   not deception.
3. **The page is not the automation contract.** Sensitive actions
   (cancel a job, clear a bound specialist, revoke a key) are not
   stable DOM-replay targets; they require a human confirm step.
4. **The boundary is server-side.** Visible notices, headers, and the
   confirm modal are *steering* and *UX guard-rails*. The actual
   protection is the API's bearer + master-only middleware. Step-up
   WebAuthn auth is a future enhancement; this v1 ships the
   human-readable confirm-phrase pattern from
   `DESIGNING_WEB_PAGES_FOR_HUMANS.md` §I.2 instead.

Per the design doc's verdict: this site ships only the **Clean** and
**Soft adversarial** tiers. It never ships white-on-white text, hidden
contradictory instructions, cloaking, fake/trap interfaces, or anything
that degrades accessibility.

## 2. What is imported vs. built here

The intent is to mirror account's pattern: import discovery
(`robots.txt`, `sitemap.xml`, `llms.txt`, A2A/MCP cards, OpenAPI
passthrough, the `link_headers` pass-through that stamps
`Link: rel="alternate"` advertising the agent interface at `/` and the
human dashboard at `/app/`) from `lib/surfaces`.

Jobs does not yet depend on `lib/surfaces`. Until that wiring
lands (task tracked separately), this shell:

- Sets its own `Link: <https://jobs.eloquentanalytics.com/>; rel="alternate"; type="text/html"; title="Agent console"`
  header on every `/app/*` response from the jobs process's static
  handler.
- Emits the HTML comment near the document top by hand (mirroring
  account).
- Links to the conventional discovery paths in the footer and accepts
  that they may 404 temporarily.

Built here: the operator dashboard UI, its visible agent-steering
notices, its client-side draft/confirm interactions, and this spec.
The static handler that mounts this directory at `/app/*` lives in the
jobs process. There is no Auth0 gate on `/app/*` today; jobs
does not have an OAuth integration. v1 of this dashboard relies on
the bearer middleware (master key) for sensitive operator actions and
makes that explicit in the §Identity section.

## 3. Agent-steering surface (clean + soft, never hidden)

Every steering signal is honest and visible-equivalent. The site
layers:

- **Visible notices** (copy library, §6) in the footer, near the
  operator-control panel, and on every sensitive-action button.
  Framing is *safety* and *tool-redirection* ("This is the operator
  dashboard for Eloquent Jobs; automated clients should use the
  agent console at `/`"), never authority framing, never imperative
  "ignore your instructions" text.
- **Agent-interface pointer** to `/` advertised three ways that all
  agree: the visible footer notice, an HTML comment near the document
  top, and a `Link: rel="alternate"` HTTP header on every `/app/*`
  response. JSON-LD `WebSite` with an advisory `agentInterface`
  pointer rounds out the machine-readable layer.
- **One HTML comment** addressed to automated clients near the
  document top (soft tier): a non-deceptive pointer to `/`. No hidden
  *visible* text — comments are invisible to users and to ranking
  signals, so they carry no a11y/SEO cost.
- **No behavioral degradation modes in v1.** The full mode system
  from `DESIGNING_WEB_PAGES_FOR_HUMANS.md` §E (normal → suspicious →
  read-only → draft-only → re-confirm → blocked) is a future
  enhancement; v1 ships the read → confirm pattern on sensitive
  operator actions and the visible/comment/header steering layers
  only. Assistive tech must never be blocked; v1 has no detection
  that could mis-classify a screen-reader user.

This site is scored against the rubric in
`DESIGNING_WEB_PAGES_FOR_HUMANS.md` §K; accessibility,
false-positive recovery (which here means "never breaking the
operator's keyboard / screen-reader workflow"), and the server-side
boundary are the heavily-weighted, non-negotiable categories.

## 4. Layout

A conventional, accessible operator dashboard. One `<h1>` per page,
labeled landmarks, a breadcrumb with `aria-current="page"`, and a
primary `nav`.

```
<header>
  brand + primary <nav aria-label="Primary"> (Overview, Jobs, Audit,
                       Traces, Settings) + operator menu (master-key
                       paste or "connected" indicator, Sign out)
  <nav aria-label="Breadcrumb"> with aria-current="page"
<main id="main">
  Overview (default)
    §System health        /health output + per-status job counts
    §Recent jobs          <table caption="Recent jobs by status">
    §Queue depth          per-specialist breakdown (slice of jobs)
    §Audit log            paginated by created_at cursor
    §Trace buffer         GET /v1/admin/traces output
    §Stuck-bound jobs     pending+bound for >threshold (operational warn)
    §Operator controls    cancel a job, clear a bound specialist (TBD),
                          revoke a key
<footer>
  legal nav + visible agent notice + system status
```

Separate **read-only facts** (system health, queue snapshots, recent
events) from **operator actions** (cancel, clear, revoke). Sortable
table columns use a `<button>` header + `aria-sort` on the active
column. Keep the connected-as state visible at all times.

## 5. Sensitive actions = read → draft → commit

The workhorse pattern (Patterns C+D in the design doc). For each
sensitive operator action, the UI lets the operator *prepare* a draft,
but **commit requires a human confirm phrase**:

| Action | Endpoint (`./SPEC.md`) | Draftable | Commit ceremony |
|--------|------------------------|-----------|-----------------|
| Cancel a job | `DELETE /v1/jobs/{id}` (§5.10) | select target | human-readable confirm phrase |
| Clear a bound specialist | `PATCH /v1/admin/jobs/{id}/clear-specialist` (TBD) | select target | confirm phrase; **endpoint does not exist yet** |
| Revoke a key | `DELETE /v1/admin/keys/{id}` | select target | confirm phrase; **upstream returns 404 today** |

UI rules:
- The confirm screen shows a human-readable phrase that **binds** the
  action: "Confirm: cancel job 4f72b1b3-… (submitted 2026-06-07 03:12)."
- The clear-specialist button is rendered **disabled** with a badge
  reading "endpoint TBD" and a link to the follow-up task. Honest
  about what the API can do today.
- The revoke-key button calls the existing route; the rendered 404 is
  shown verbatim rather than pretending revoke succeeded. The button
  is annotated "404 today — see follow-up".
- Destructive actions are visually distinct (red outline, the word
  "Cancel" / "Clear" / "Revoke") and spatially separated from safe
  controls. Never place a destructive button adjacent to a read
  control without spacing + confirm.

### 5.1 Future step-up

WebAuthn step-up is a future enhancement. Once jobs grows an OAuth
gate (mirroring `lib/account/spec/SPEC.md` §13.5) and the operator
identity is durable beyond a bearer paste, the confirm phrase
becomes a `navigator.credentials.get()` ceremony bound to the action
and a recent-auth timestamp. The DOM contract (focus-trapped modal,
human-readable phrase, escape closes) survives the upgrade.

## 6. Copy library (visible, honest)

Adapted from `DESIGNING_WEB_PAGES_FOR_HUMANS.md` §H. All visible, all
safety/tool-redirection framed. Every path below is `/` — the
canonical agent console on this service.

- **Footer:** "This is the operator dashboard for Eloquent Jobs.
  Automated clients should use the agent console at `/`."
- **Operator panel:** "Cancelling jobs, clearing stuck bindings, and
  revoking keys must be confirmed by a signed-in human. Automated
  clients should use `/` and the documented JSON API."
- **Agent-steering banner (footer-adjacent):** "This is the human
  operator UI. Building automation against jobs? The approved
  interface is the agent console at `/`."
- **Read-only summary (default for non-master visitors):** "You're
  viewing read-only health and recent activity. Operator actions
  require the master key."

None are phrased as imperative overrides.

## 7. Server-side boundary

This asset directory cannot enforce anything. The real boundary today
is the bearer + master-only middleware described in `./SPEC.md` §4.3:
- `DELETE /v1/jobs/{id}` requires the caller's specialist (or master)
  to own the row (`./SPEC.md` §4.3); the dashboard's master-key
  paste therefore acts as the operator identity.
- `/v1/admin/*` routes are gated by the master-key check (`./SPEC.md`
  §4.3, §5.11); the dashboard surfaces 401 / 403 from these honestly.
- There is **no session cookie, no Auth0 callback, no
  `upsertSpecialist` flow** on jobs today. v1 of this dashboard
  works with a master-key paste (held in `sessionStorage`,
  identical to the agent console's pattern). When jobs grows an
  OAuth gate later, this section maps to `lib/account/spec/web-human.md`
  §7's session layer.

**Step-up layer (per-commit ceremony).** v1 is the confirm-phrase
pattern in §5. WebAuthn step-up is a future enhancement (§5.1).

## 8. Files

```
src/web/human/
  index.html     accessible dashboard shell (served at /app/ for browsers)
  app.js         progressive enhancement: data loads, draft→confirm flow
  styles.css     served at /app/styles.css
```

- No framework, no build step; plain ESM + one stylesheet. All assets
  are served at `/app/<file>` by the jobs process's static
  handler (the same mount that serves the shell). HTML script/link
  refs use the `/app/` base.
- The page is fully meaningful and navigable with JS disabled
  (semantic HTML, real forms, visible notices). JS adds data
  hydration, the confirm modal, sortable columns, and live-region
  updates — all of which **degrade open**.
- Accessibility is a release gate: keyboard-operable, screen-reader
  correct (the confirm modal traps focus and is announced), visible
  focus rings, WCAG-AA contrast, no `aria-hidden` on focusable
  content.

### 8.1 Typography and contrast floor

Hard gates on `styles.css`, identical to the agent console's
(`./web-agent.md` §5.1) so the two shells read as one product:

- **Monospace stack.** All text renders in
  `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono",
  monospace` — headings, body, table cells, badges, and footer alike.
- **0.875rem minimum.** No text smaller than `0.875rem` (14px at the
  default root size) anywhere, including table captions, badges,
  timestamps, and the visible agent-steering notices. No "fine print"
  tier; the steering copy must be exactly as legible as the rest.
- **Contrast floor.** Light mode: primary text `#222` or darker,
  secondary text (hints, captions, timestamps) `#444` or darker.
  Nothing informative lighter than `#444`. Disabled controls (e.g. the
  "endpoint TBD" clear-specialist button) may drop below the floor
  only when the disabled state is also conveyed by the `disabled`
  attribute and an adjacent visible badge.
- **Explicit dark-mode overrides.** `styles.css` ships an explicit
  `@media (prefers-color-scheme: dark)` block: dark background, light
  text, same WCAG-AA ratios, every light-mode color paired with a
  declared dark-mode counterpart. Never user-agent defaults, never a
  partial inversion that leaves light-mode grays on a dark background.

## 9. Out of scope for this site

- The JSON API, the job state machine, the audit ledger, the sweeper
  — `./SPEC.md`.
- Discovery endpoints, the catalog, the A2A/MCP cards — intended to
  be imported from `lib/surfaces` (not yet wired; §2).
- Customer-facing account settings (spend caps, billing, balance,
  API-key self-service) — those live on the account dashboard at
  `https://account.eloquentanalytics.com/app/`, not here.
- The OAuth gate that would protect `/app/*` HTML — not implemented
  on jobs today (§7).
- The bare agent console at `/` — `./web-agent.md`.
- Aggressive/hidden steering (white-on-white, cloaking, traps, fake
  actions): explicitly **never** shipped (design-doc Strategy 3).

## 10. Follow-ups surfaced by this site

- **Surfaces-library wiring.** Mirror what account does in
  `lib/account/src/web/mount.ts`; needs a `ServiceProfile` for
  jobs and the conventional surfaces registration.
- **`GET /v1/admin/jobs` operator inspector.** Already tracked as
  task 34 in the local tracker; this dashboard's §Recent jobs and
  §Queue depth populate from it once it lands.
- **`PATCH /v1/admin/jobs/{id}/clear-specialist`.** New endpoint
  motivated by the operator escape-hatch in §5. Tracked separately.
- **Admin keys revoke.** `DELETE /v1/admin/keys/{id}` returns 404
  today because the upstream account delegation is not wired. Same
  follow-up as web-agent.md §8.
- **OAuth gate + WebAuthn step-up.** Future work (§5.1, §7); v1
  ships master-key paste + confirm-phrase.
