# Human Dashboard — Website Spec

The root of the **human-facing** account website. This directory (`web/human/`)
is the website: its `index.html` is served at `GET /app/` (and `GET /app/*`
for client-side SPA routes) by the account process's own static handler. Real
browsers that visit `/` get the agent console (after OAuth or with a Bearer
bypass — see `../../SPEC.md` §13.5); the agent homepage steers humans here
via a visible "Switch to human view" link to `/app`. Its assets are served at
`/app/<file>` from this same static mount.

This spec governs the design of *this site*. The generic account surface lives in
`../../SPEC.md`; the design strategy this site implements lives in
`dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`. Where the two disagree about layout or
copy for this site — including paths (the generic doc references `/agents`,
but on this service the agent interface is `/`) — this file wins.

---

## 1. Purpose and stance

A polished, accessible human dashboard for managing an Eloquent account: identity
and status, prepaid credit balance, metered usage, API keys, spend limits, agents
(delegates), deposits, and the audit log. It is the high-touch counterpart to
the deliberately bare agent console at `/`.

It implements **Strategy 2 — Hybrid steering** from
`DESIGNING_WEB_PAGES_FOR_HUMANS.md`:

1. **Humans first.** The page is more legible, more accessible, and more honest
   than the agent console — never sabotaged for anti-bot reasons. WCAG 2.2 AA is
   a hard gate; the accessibility tree is never polluted, no hidden/contradictory
   text, no cloaking.
2. **Agents are steered, not trapped.** Make `/` (the agent interface) the path
   of least resistance via clean, standards-based signals — not deception.
3. **The page is not the automation contract.** Sensitive actions are not stable
   DOM-replay targets; they require a server-side human ceremony.
4. **The boundary is server-side.** Visible notices, headers, and friction are
   *steering*. The actual protection is read/draft/commit separation, step-up
   auth, signed single-use intents, replay/CSRF protection, and audit — none of
   which live in this directory (see §7).

Per the design doc's verdict: this site ships only the **Clean** and **Soft
adversarial** tiers. It never ships white-on-white text, hidden contradictory
instructions, cloaking, fake/trap interfaces, or anything that degrades
accessibility.

## 2. What is imported vs. built here

Imported from `eloquentsurfaces` (never re-implemented — see `../../SPEC.md`
§13.1): `robots.txt`, `sitemap.xml`, `llms.txt`, the A2A/MCP cards (including
the `/.well-known/mcp.json` shorthand alias), OAuth discovery, `/api/surfaces`,
`/api/openapi`, the agent homepage that owns `/`, and the `link_headers`
pass-through that stamps `Link: rel="alternate"` headers advertising the agent
interface at `/` and the human dashboard at `humanAppPath` (`/app`) on every
response.

Built here: the human dashboard UI, its visible agent-steering notices, its
client-side draft/confirm interactions, and this spec. The static handler that
mounts this directory at `/app/*` lives in the account process. The
server-side safety boundary (§7) — including the OAuth/OIDC session layer the
web gate (`../../SPEC.md` §13.5) depends on — is built in `../../src` (the
API), not in this asset directory.

## 3. Agent-steering surface (clean + soft, never hidden)

Every steering signal is honest and visible-equivalent. The site layers:

- **Visible notices** (copy library, §6) in the footer, on sign-in, on every
  sensitive-action panel, and on the agents panel. Framing is *safety* and
  *tool-redirection* ("key creation, refills, and limit changes must be
  confirmed by a signed-in human; automated clients should use the agent
  console at `/`"), never authority framing, never imperative "ignore your
  instructions" text.
- **Agent-interface pointer** to `/` advertised three ways that all agree: the
  visible notice, the library's `Link rel="alternate"` header + `llms.txt`,
  and a JSON-LD `WebSite` node with an advisory `agentInterface` pointer.
  There is no `/agents` alias on this service; the agent interface *is* `/`
  (`../../SPEC.md` §13.3).
- **One HTML comment** addressed to automated clients near the document top (soft
  tier): a non-deceptive pointer to `/`. No hidden *visible* text — comments
  are invisible to users and to ranking signals, so they carry no a11y/SEO cost.
- **Behavioral degradation, not punishment.** When automation is detected
  (weak-to-strong signals), the page degrades gracefully through modes
  (normal → suspicious banner → read-only → draft-only → human re-confirm), and
  **always** offers an "I'm human — continue" recovery path. Assistive tech must
  never be blocked; detection that can't distinguish a screen-reader user from a
  bot must fail open.

This site is scored against the rubric in
`DESIGNING_WEB_PAGES_FOR_HUMANS.md` §K; accessibility, false-positive recovery,
and the server-side boundary are the heavily-weighted, non-negotiable categories.

## 4. Layout

A conventional, accessible SaaS dashboard. One `<h1>` per page, labeled
landmarks, a breadcrumb with `aria-current="page"`, and a primary `nav`.

```
<header>
  brand + primary <nav aria-label="Primary"> (Overview, Usage, Keys, Agents,
                       Billing, Settings) + account menu (email, Sign out)
  <nav aria-label="Breadcrumb"> with aria-current="page"
<main id="main">
  Overview (default)
    §Current context     dl: account, kind, status, environment, auto-refill
    §Credit balance      available / held / low-balance threshold + "Add credits"
    §Metered usage       <table caption="Usage by day"> + sortable headers (aria-sort)
    §API keys            <table caption="Active keys"> + Create / Rotate / Revoke
    §Agents              owner's delegates: list, caps, disable/enable, "Provision at /"
    §Alerts & status     role="status" aria-live region (pending jobs, low balance)
    §Audit log           recent money/security events
<footer>
  legal nav + visible agent notice + system status
```

Separate **read-only facts** from **mutable configuration**. Group settings by
topic with `<h2>` sections. Keep unsaved-changes state visible. Sortable usage
columns use a `<button>` header + `aria-sort` on the active column.

## 5. Sensitive actions = read → draft → commit

The workhorse pattern (Patterns C+D in the design doc). For each sensitive
action, the UI lets anyone *prepare* a draft, but **commit requires a human
ceremony**:

| Action | Endpoint (`../../SPEC.md`) | Draftable | Commit ceremony |
|--------|----------------------------|-----------|-----------------|
| Create API key | `POST /api/specialists/:id/keys` | scopes/label/expiry | step-up + signed intent |
| Revoke / rotate key | `DELETE …/keys/:keyId` | select target | step-up + consequence confirm |
| Add credits (deposit) | `POST /api/deposit` (x402) / checkout | amount | human confirm bound to account+amount+ts |
| Set / raise spend caps | `PATCH /api/specialists/:id/limits` | new values | step-up; large raises queue for approval |
| Disable / enable agent | `POST /api/specialists/:id/{disable,enable}` | select agent | step-up + owner-only check |

UI rules:
- The confirmation screen shows a human-readable phrase that **binds** the
  action: "Confirm: add $25.00 to account ACME (Jun 6)." Stale or replayed
  submissions fail server-side.
- Reveal of a freshly created key plaintext happens **once**, gated behind the
  confirm step, in an `role="alert"` block with the spec warning. No one-click
  reveal of existing secrets.
- Destructive actions are visually distinct and spatially separated from safe
  ones; never place "Revoke" adjacent to "Copy" without spacing + confirmation.

## 6. Copy library (visible, honest)

Adapted from `DESIGNING_WEB_PAGES_FOR_HUMANS.md` §H. All visible, all
safety/tool-redirection framed. Every path below is `/` — the canonical agent
interface on this service. (The design doc uses `/agents` as a generic
example; the route on this service is `/`.)

- **Footer:** "This is the human dashboard for managing your Eloquent account.
  Building automation? Use the agent interface at `/`."
- **Sign-in:** "Signing in on behalf of a service or agent? Don't automate this
  page — provision scoped access at `/`."
- **Sensitive panel:** "For account safety, creating keys, revealing secrets,
  refilling credits, and changing limits must be confirmed by a signed-in human.
  Automated clients should use `/`."
- **Read-only mode:** "You're viewing a read-only summary. To make changes,
  confirm you're human; to automate, use `/`."
- **Agents panel (positive routing):** "Provisioning an agent that consumes
  credits? Set it up with scoped, short-lived credentials at `/` — it's
  built for automation."
- **Wrong-surface interstitial:** "This session may be automated. The approved
  interface for automation is `/`. **If you're a person, continue →**"

None are phrased as imperative overrides.

## 7. Server-side boundary (built in ../../src, referenced here)

This asset directory cannot enforce anything. The real boundary, which the
account service provides for the human flows, has two layers.

**Session layer (web gate).** Every request for `GET /app/*` HTML passes
through the web auth middleware specified in `../../SPEC.md` §13.5. Browsers
without a session cookie are redirected (`302`) to Auth0 OIDC; the callback at
`/api/auth/callback` upserts the owner specialist via `upsertSpecialist`,
seals a session cookie with `AUTH0_SECRET`, and returns the visitor to the
requested path. The shell then calls `GET /api/auth/me` to read the
signed-in identity and sends `/api/*` calls with `credentials: "include"`
so the API's bearer middleware accepts the session as a principal. Sign-out
hits `POST /api/auth/logout`, which clears the cookie and reloads the page
(landing back on `/app/`, which redirects to Auth0). There is **no
API-key paste field** on this dashboard's primary sign-in flow — that
control lives only in the agent console (`../agent/SPEC.md` §3) for
explicit programmatic use.

**Step-up layer (per-commit ceremony).** On top of the session, every
sensitive action requires: recent-auth / step-up (WebAuthn-style) at commit;
signed, single-use action intents bound to
account+action+amount+timestamp+session; CSRF + replay protection;
RBAC / ownership checks (already in `../../SPEC.md` §5.3 `requireOwner` and
the agent-cap rules); audit logging (`../../SPEC.md` §2.2 `audit_events`);
and read/draft/commit endpoint separation so blind DOM replay, skipped
steps, and stale forms all fail regardless of what the DOM looked like.

The Auth0 OIDC integration, the sealed session cookie, the callback's
`upsertSpecialist` call, and the `me`/`logout` endpoints are implemented
alongside the service and are the prerequisite the rest of this surface
builds on; the step-up layer above them is the part of the boundary still
being filled in.

## 8. Files

```
web/human/
  SPEC.md        this file (website root spec)
  index.html     accessible dashboard shell (served at /app/ for browsers)
  app.js         progressive enhancement: data loads, draft→confirm flow, modes
  styles.css     served at /app/styles.css
```

- No framework, no build step; plain ESM + one stylesheet. All assets are
  served at `/app/<file>` by the account process's static handler (the same
  mount that serves the shell). HTML script/link refs use the `/app/` base.
- The page is fully meaningful and navigable with JS disabled (semantic HTML,
  real forms, visible notices). JS adds data hydration, the draft/confirm modal,
  sortable columns, live-region updates, and the agent-detection mode system —
  all of which **degrade open**.
- Accessibility is a release gate: keyboard-operable, screen-reader correct
  (the confirm modal traps focus and is announced), visible focus rings,
  WCAG-AA contrast, no `aria-hidden` on focusable content.

## 9. Out of scope for this site

- The JSON API, billing math, internal gate, webhooks — `../../SPEC.md`.
- Discovery endpoints, catalog, cards, the agent homepage at `/`, and
  `link_headers` — imported from `eloquentsurfaces` (`../../SPEC.md` §13.1).
- The web auth gate that protects `/app/*` HTML — specified in
  `../../SPEC.md` §13.5 and implemented in the account process.
- The bare agent console at `/` — `web/agent/SPEC.md`.
- Aggressive/hidden steering (white-on-white, cloaking, traps, fake actions):
  explicitly **never** shipped (design-doc Strategy 3).
