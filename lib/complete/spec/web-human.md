# Human Dashboard — Website Spec

> **Banner — replacement service, dashboard redesign deferred.** This
> file specifies the human-facing dashboard for the NEW `complete` — the
> multi-model **synthesis orchestrator** (see `./SPEC.md`). The dashboard
> shipping today at `complete.eloquentanalytics.com/app/` is the **job
> board's** operator dashboard; it moves to `lib/jobs` with the rename
> (`lib/jobs/spec/RENAME.md`). **The full human-dashboard redesign for
> the orchestrator is deferred** to a later milestone (`./SPEC.md` §13
> lists `web-human.md` as a later milestone after the agent console).
> This document is the minimal adaptation that keeps the human surface
> coherent until that redesign lands: it states the scope, points the
> human at the orchestrator's concepts, and pins the non-negotiable
> constraints any future build must honor. Nothing here is implemented
> yet.

The root of the **human-facing** complete website. This directory
(`src/web/human/`) is the website: its `index.html` is served at
`GET /app/` (and `GET /app/*` for client-side routes) by the complete
process's own static handler. Real browsers that visit `/` get the agent
console; the agent homepage steers humans here via a visible "Switch to
human view" link to `/app/`.

This spec governs the design of *this site*. The generic complete surface
(the synthesis API, resolution/ranking, the audit ledger) lives in
`./SPEC.md`; the design strategy this site implements lives in
`dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`. Where the two disagree about
layout or copy for this site — including paths (the generic doc
references `/agents`, but on this service the agent interface is `/`) —
this file wins.

---

## 1. Purpose and scope (minimal, pending redesign)

A polished, accessible **operator dashboard** for the synthesis
orchestrator: recent completions by status, the resolution/ranking
decision per completion (which sources were drawn, which became the
synthesizer), per-candidate job state, the synthesized answer, the audit
ledger, and a small set of operator escape hatches (cancel a stuck
completion) behind a confirm step.

This dashboard is **operator-oriented**, not customer-facing.
Customer-facing settings (spend caps, billing, credit balance, API-key
self-service) belong on the account dashboard at
`https://account.eloquentanalytics.com/app/`. The complete human
dashboard's job is observability of the *synthesis pipeline* — what did
each prompt fan out to, which model synthesized, what failed, where is
spend going — not customer self-service.

**What changes from the job-board dashboard.** The job board's operator
dashboard was organized around the job queue (queue depth by specialist,
stuck-bound jobs, the lease/heartbeat lifecycle). The orchestrator's is
organized around the **completion** as the unit: each row is one prompt
that became a fan-out plus a synthesis, and the dashboard's distinctive
view is making that shape legible — the resolved source list, the
strongest-pick, the candidate grid, and the one collapsed answer. The
underlying job rows are the job board's surface (`lib/jobs/spec/`), linked
to but not owned here.

**Why the full redesign is deferred.** The orchestrator's data model
(`completions` with `resolved_json`, `slots_json`, the
`pending/running/synthesizing/done/partial_failed/cancelled/failed`
lifecycle — `./SPEC.md` §2, §6) differs enough from the job board's that
a faithful operator view is a real design effort, not a rename. Rather
than ship a half-adapted job-board dashboard, the first orchestrator
milestone ships the agent console (`./web-agent.md`) and the API; the
human dashboard follows once the API is exercised in practice and the
operator's real questions are known. Until then, `/app/` may serve a
minimal placeholder that links to the agent console and the discovery
surfaces, or be omitted entirely (the surfaces `human_homepage` is
suppressed either way, `./SPEC.md` §10).

## 2. Strategy and non-negotiable constraints

When the redesign is built, it implements **Strategy 2 — Hybrid
steering** from `DESIGNING_WEB_PAGES_FOR_HUMANS.md`, and it MUST honor
the following (these are pinned now so the deferred build has a fixed
target):

1. **Humans first.** More legible, more accessible, and more honest than
   the agent console — never sabotaged for anti-bot reasons. WCAG 2.2 AA
   is a hard gate; the accessibility tree is never polluted; no
   hidden/contradictory text, no cloaking.
2. **Agents are steered, not trapped.** `/` (the agent console) is the
   path of least resistance via clean, standards-based signals — not
   deception.
3. **The page is not the automation contract.** Sensitive actions
   (cancel a completion) are not stable DOM-replay targets; they require
   a human confirm step (the confirm-phrase pattern from
   `DESIGNING_WEB_PAGES_FOR_HUMANS.md` §I.2; WebAuthn step-up is a future
   enhancement).
4. **The boundary is server-side.** Visible notices and the confirm
   modal are steering and UX guard-rails; the actual protection is the
   API's bearer + master-only middleware (`./SPEC.md` §4).

Per the design doc's verdict, this site ships only the **Clean** and
**Soft adversarial** tiers — never white-on-white text, hidden
contradictory instructions, cloaking, fake/trap interfaces, or anything
that degrades accessibility.

## 3. Typography and color (normative, applies to the deferred build)

The same normative typography/color contract as the agent console
(`./web-agent.md` §6) governs this dashboard:

- **Font family:** `ui-monospace, SFMono-Regular, Menlo, "Courier New",
  monospace` for all text.
- **Minimum size:** `0.875rem` (14px) for **all** text — captions, table
  cells, hints included.
- **Light scheme (default):** `#222` body on `#fff`; muted text no
  lighter than `#444` (WCAG AA 4.5:1 floor; `#444` on `#fff` clears it
  comfortably).
- **Dark scheme:** an **explicit** `@media (prefers-color-scheme: dark)`
  block (e.g. `#eee` on `#111`, muted no lighter than `#bbb`). The page
  ships its own dark palette and MUST NOT rely on browser auto-inversion.
- High-contrast `:focus-visible` indicators (not color-only); destructive
  actions distinct by border + word, never color alone.

A polished human dashboard may layer a richer presentation (sortable
completion tables, a candidate-grid view, cost-per-completion summaries,
a synthesis-prompt inspector) on top of these constraints, but it never
drops below them.

## 4. What is imported vs. built here

Mirror the account/jobs pattern: import discovery (`robots.txt`,
`sitemap.xml`, `llms.txt`, A2A/MCP cards, OpenAPI passthrough, the
`link_headers` pass-through stamping `Link: rel="alternate"` advertising
the agent interface at `/` and the human dashboard at `/app/`) from
`lib/surfaces` (`./SPEC.md` §10). Built here: the operator dashboard UI,
its visible agent-steering notices, its client-side draft/confirm
interactions, and this spec. The static handler that mounts this
directory at `/app/*` lives in the complete process. There is no Auth0
gate on `/app/*` in v1; sensitive operator actions rely on the bearer
middleware (master key) and an in-page confirm step, made explicit in
the dashboard's Identity section when built.

## 5. Out of scope for this site

- The JSON API, resolution/ranking, the synthesis prompt, the audit
  ledger, the sweeper — all in `./SPEC.md`.
- Customer self-service (billing, spend caps, key management) — the
  account dashboard.
- The raw-candidate fan product and its operator view — `sample`'s
  surfaces, not this one.
- The OAuth gate (complete has none — `./web-agent.md` §1.1).
- The underlying job rows' lifecycle/queue views — the job board's
  operator dashboard at `lib/jobs/spec/web-human.md`.
</content>
