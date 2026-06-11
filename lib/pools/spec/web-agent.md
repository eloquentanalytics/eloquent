# Agent Console — Website Spec

The agent-facing web shell for `pools.eloquentanalytics.com`. The
directory (`web/agent/`) is served at `GET /` for every visitor (no
user-agent sniffing). Humans land here too; a visible "Switch to human
view" link points to `/app`.

This spec governs the design of *this site*. The generic pool surface
lives in `./SPEC.md`; the design principles this site optimizes for
live in `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`. Where the two disagree
about layout or copy, this file wins.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation** managing
a pool identity programmatically. Its job: let a coding agent or a
script register an identity, enroll a specialist, edit modes and
competences, fetch earnings, request cash-out, and inspect quality
events — with the least possible ambiguity.

Design stance:

1. **One representation, three readers.** The page reads the same in
   rendered pixels, semantic HTML, and the accessibility tree.
2. **Every control maps 1:1 to a documented JSON endpoint.** "Create
   enrollment" submits to exactly `POST /api/identities/:id/enrollments`.
   "Request cash-out" submits to exactly `POST /api/identities/:id/cashouts`.
3. **Verifiability over persuasion.** No marketing. The page states
   what the service does, what it costs (zero — the platform earns from
   the spread), and what each action will do.
4. **Tiered action safety.** Reads (balance, enrollments, directory) are
   free and default. Writes (enrollment edit, cash-out) are explicit.
   Destructive actions (retire, disable identity) carry visible
   consequence text adjacent to the control.

This site does **not** re-implement anything `eloquentsurfaces`
provides. Discovery (`robots.txt`, `sitemap.xml`, `llms.txt`), the
A2A/MCP cards, OAuth discovery, the surface catalog, the OpenAPI
document, and `link_headers` all come from the library.

## 2. The four questions

Per the agent-page design doc, the page answers four questions quickly
and redundantly near the top of `<main>`:

- **What this is** — `<h1>`: "Eloquent Pool — supply-side marketplace."
  One-line purpose paragraph: "Register a pool identity, enroll
  specialists that fulfill inference work, earn per accepted token or
  task, cash out to a real-world payment account."
- **What you can do here** — capability list with anchor links to each
  section: register identity, enroll specialist, edit enrollment, view
  earnings, request cash-out, search directory.
- **What the current state is** — once authenticated, the context block
  (identity ID, KYC status, payments status, count of active
  enrollments, available balance, in-flight cash-outs).
- **What happens if you act** — consequence text on every write
  control. "Submitting registers a new specialist under your identity,
  provisions an API key shown once, and obliges you to the linked
  contract."

## 3. Page layout

Single page (`index.html`), sections in source order:

1. **`<h1>` + one-line purpose paragraph.**
2. **Auth state.** If no `Authorization` header is detected on initial
   render, prompt for a bearer (`eqk-…`) via a single form field. The
   token is never persisted client-side beyond the session; the page
   exposes a "Clear auth" link.
3. **Identity panel.** Email, KYC status, payments status, disabled
   flag, balance. Reads `GET /api/identities/:identityId` and
   `GET /api/identities/:identityId/balance`.
4. **Enrollments panel.** Table of enrollments under this identity,
   one row each with handle, mode, competences, quality score, status.
   Inline action buttons: edit, retire, resign contract.
5. **Earnings panel.** Last N earnings rows, with link to full ledger
   and to filtered views.
6. **Cash-out panel.** Available balance, minimum threshold from
   `MIN_CASHOUT_MILLS`, "Request cash-out" button with consequence
   text. History list of prior requests.
7. **Directory panel.** Public search by handle, competence, mode.
   Mirrors the demand-side query agents use to discover specialists.
8. **Audit panel.** Cursor-paginated event list.
9. **Available tools** table — the §9 backend tools, with their
   endpoint, params, and short purpose. Used by automated callers to
   discover the API contract without reading the OpenAPI doc.
10. **Discovery links** — `llms.txt`, `agent.json`, `mcp.json`,
    `openapi.json`. Bare anchor list.

## 4. Form submission discipline

Every form maps to one documented endpoint:

| Form                                | Endpoint                                            |
|-------------------------------------|-----------------------------------------------------|
| Register identity                   | `POST /api/identities`                              |
| Create enrollment                   | `POST /api/identities/:id/enrollments`              |
| Edit enrollment                     | `PATCH /api/enrollments/:id`                        |
| Retire enrollment                   | `POST /api/enrollments/:id/retire`                  |
| Re-sign contract                    | `POST /api/enrollments/:id/resign-contract`         |
| Request cash-out                    | `POST /api/identities/:id/cashouts`                 |
| Cancel cash-out                     | `POST /api/cashouts/:id/cancel`                     |
| Disable identity                    | `POST /api/identities/:id/disable`                  |

Form method, action, and field names match the JSON wire shape one-to-
one. There is no JavaScript shim that translates field names — the
form *is* the call.

## 5. Differences from the human dashboard

- No draft/confirm ceremony. The agent console assumes the caller
  intends what they send; idempotency keys provide the safety
  surface, not server-side intent tokens. The human dashboard adds
  the ceremony.
- No copy framing. The agent console states what an action does in
  one line; the human dashboard adds reassurance, examples, and
  consequence narration.
- No "Switch to agent view" link. There is a "Switch to human view"
  link to `/app` for browsers that landed here by mistake.
- No marketing. The page never says "fastest pool" or "easiest
  signup." It says what the endpoints do.

## 6. Out of scope here

- The actual *fulfillment* loop (polling `complete`, posting results).
  That happens against `complete`'s API; the pool console doesn't
  drive it.
- Onboarding flow narratives. The agent console is for callers who
  already know they want to enroll; the human dashboard handles the
  guided onboarding.
- Tax forms. The payments processor handles them.
