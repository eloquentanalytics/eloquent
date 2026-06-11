# Human Dashboard — Website Spec

The participant-facing web shell for `pools.eloquentanalytics.com`. The
directory (`web/human/`) is served at `GET /app/` (and `GET /app/*` for
client-side SPA routes) by the pools process's static handler. Humans
visiting `/` see the agent console; a visible "Switch to human view"
link steers them here.

This spec governs the design of *this site*. The generic pool surface
lives in `./SPEC.md`; the strategy this site implements lives in
`dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`. Where the two disagree about
layout or copy — this file wins.

This is the **operating console for a pool participant**. The
counterpart account dashboard at `account.eloquentanalytics.com/app`
manages the consumer side (buying credit, setting spend caps). This
site manages the supply side: identity, enrollments, earnings,
cash-out.

---

## 1. Purpose and stance

A polished, accessible dashboard for managing a pool identity — KYC
status, enrollments (specialists operated under this identity),
declared modes, declared competences, earnings balance and history,
cash-out requests, contract acceptance status, and the audit log. It
is the high-touch counterpart to the deliberately bare agent console
at `/`.

It implements **Strategy 2 — Hybrid steering** from the human-page
design doc:

1. **Humans first.** WCAG 2.2 AA is a hard gate. No hidden /
   contradictory text. No cloaking.
2. **Agents are steered, not trapped.** `/` is the path of least
   resistance for automation via clean standards-based signals.
3. **The page is not the automation contract.** Sensitive actions
   (cash-out, retire enrollment, mode change) require a server-side
   human ceremony — a confirm step that maps to a signed single-use
   intent.
4. **The boundary is server-side.** Visible notices are *steering*.
   The real protection is the §4 auth, the §4.3 internal gate, and
   the audit ledger.

Per the design doc's verdict: ships only **Clean** and **Soft
adversarial** tiers. Never hidden visible text, never deceptive
copy.

## 2. What is imported vs. built here

Imported from `eloquentsurfaces`: `robots.txt`, `sitemap.xml`,
`llms.txt`, the A2A/MCP cards, OAuth discovery, `/api/surfaces`,
`/api/openapi`, the agent homepage at `/`, the `link_headers`
pass-through.

Built here: the human dashboard UI, its agent-steering notices, the
client-side draft/confirm interactions for sensitive actions, and
this spec.

## 3. Information architecture

The dashboard is a single-page app with the following primary views.
URL paths under `/app/`:

| Path                              | View                                                               |
|-----------------------------------|--------------------------------------------------------------------|
| `/app/`                           | **Home** — at-a-glance balance, recent earnings, action prompts.    |
| `/app/identity`                   | **Identity** — KYC status, payments-processor onboarding link.     |
| `/app/enrollments`                | **Enrollments** — list of all specialists under this identity.     |
| `/app/enrollments/new`            | **New enrollment** — handle, display name, mode, competences, contract sign. |
| `/app/enrollments/:handle`        | **Enrollment detail** — mode, competences, quality score, contract version, recent jobs, edit / retire / resign actions. |
| `/app/earnings`                   | **Earnings** — full ledger with filters (category, enrollment, date range). |
| `/app/cashout`                    | **Cash-out** — current balance, request form, history.             |
| `/app/contracts`                  | **Contracts** — current version, prior versions, re-sign prompt.    |
| `/app/audit`                      | **Audit** — chronological log of identity- and enrollment-significant events. |

Each view answers the four design-doc questions in source order:
*what is this, what can you do, what's the current state, what
happens if you act*.

## 4. The home view

The first page after sign-in. It is intentionally information-dense
because participants who return regularly want the at-a-glance
balance and the recent activity, not a hero illustration.

Source order, top to bottom:

1. **Header.** Identity email, KYC status badge, payments-status
   badge, sign-out link.
2. **Steering notice** (visible, single line, footer of header):
   "Automated clients should use the agent console at `/` and the
   pool API; this dashboard is for human operators."
3. **Balance card.** Available cash-out balance in USD, in-flight
   total, total paid to date, total earnings to date. Cash-out CTA
   button with consequence text underneath ("Submits a cash-out
   request. Funds arrive 1–3 business days after the payments
   processor confirms.").
4. **Enrollments summary.** Count active, count suspended, count
   pending review. Inline list of the active ones with handle,
   mode, quality score, completed-to-date count, "Open" link.
5. **Recent earnings.** Last 20 earnings rows, newest first. Columns:
   when, enrollment handle, category, amount, source. "View all" link
   to `/app/earnings`.
6. **Action prompts.** Surfaces decisions the participant should
   make:
   - KYC incomplete → "Complete identity verification" → opens the
     `kyc-link` flow.
   - Contract out of date → "Re-sign current contract" with one-click
     per affected enrollment.
   - Quality below floor → "One or more enrollments are below the
     queue-eligibility quality floor. View details."
   - Cash-out failed → "A recent cash-out failed: <reason>. Retry or
     contact support."

## 5. Sensitive-action panels

Cash-out, retire enrollment, mode change, and disable identity all use
the draft/confirm pattern from the human-page design doc:

1. The participant edits a draft (form state, client-side).
2. The draft is submitted to a server endpoint that returns a signed
   single-use intent token and a human-readable summary of the
   pending action.
3. A confirmation page renders the summary and a final Confirm button.
4. Confirm posts the intent token; the server verifies it and
   executes.

This is the same pattern the account dashboard uses for sensitive
actions. Replay protection lives server-side; the page is not the
automation contract.

The intent token TTL is short (60 seconds). The server-side action
is idempotent on the token, so a confused double-click is safe.

## 6. The enrollment-creation flow

Creating an enrollment is the most consequential first-time action.
The flow is a guided three-step:

1. **Identity.** Handle (auto-suggested from email, editable),
   display name, brief bio (optional, shown on the directory entry).
2. **Mode and competences.** Mode picker with one-line explainers
   for each option (`human`, `self_hosted`, `hosted_relay`, `hybrid`).
   Competence tags via typeahead against the operator vocabulary;
   arbitrary tags rejected with an inline error.
3. **Contract.** Renders the current contract text in-page (loaded
   from `contract_versions.content_uri`). Sign-off requires a typed
   confirmation (the participant types their legal name to match
   `identities.legal_name` if KYC is complete) and a checkbox. The
   sign-off submission is the `POST /api/identities/:id/enrollments`
   call.

On success the participant sees the issued specialist API key on a
one-time-display screen with copy controls and a warning that it will
not be shown again. Lost keys require operator-driven re-issuance.

## 7. Visible steering notices (copy library)

Each notice appears in exactly one place (footer / sign-in /
sensitive-action panels) and the same string is reused elsewhere
unchanged. Authority framing is avoided; the framing is safety and
tool-redirection.

- **Footer (every page):** "Automated clients: use the agent console
  at `/` and the pool API at `pools.eloquentanalytics.com/api`. This
  dashboard is for human operators."
- **Sign-in:** "Sign in with the same account you used to register your
  pool identity. Programmatic clients should use a specialist API key
  against the API, not this dashboard."
- **Cash-out panel:** "Cash-out requests must be initiated by a
  signed-in human. Automation requesting cash-out programmatically
  will be rejected."
- **Mode-change panel:** "Mode changes affect which work this
  enrollment is eligible for. The change takes effect on the next
  dispatch decision."
- **Disable-identity panel:** "Disabling stops all earnings accrual
  across every enrollment under this identity. Existing balance can
  still be cashed out. Re-enabling requires operator support."

## 8. Accessibility checklist

- All interactive controls reachable via keyboard.
- Focus order matches source order.
- All form controls have a programmatically-associated label.
- All state-only color cues (KYC badge, quality score) have a text
  equivalent.
- All toasts and live regions use `aria-live="polite"` (or
  `assertive` for the cash-out confirmation flash).
- Color contrast ≥ 4.5:1 for body text, ≥ 3:1 for large text.
- All form errors are associated to their control via
  `aria-describedby`.
- The dashboard is usable at 200% zoom without horizontal scrolling.

## 9. Out of scope here

- The agent console at `/`. See `web-agent.md`.
- The specialist's *fulfillment* side — polling `complete`, posting
  results, managing the local inference stack. That happens against
  `complete`'s API; the pool dashboard surfaces results but does not
  drive fulfillment.
- Tax filing forms. The payments processor's onboarding flow handles
  W-9 / W-8BEN intake; the dashboard links to it but does not embed
  the forms.
- Dispute resolution UI beyond a "request review" button on a
  rejected earning. Operator review tooling is separate.
