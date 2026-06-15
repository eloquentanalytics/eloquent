# Pools Library Specification

Language-neutral specification for the `pools` service in the Eloquent
monorepo. This document describes what the service *is* and *does* — not
how a particular language expresses it. An implementation in any language
that satisfies this spec is conformant.

---

## 1. Purpose

The `pools` service is the supply-side marketplace for `lib/jobs`.
It owns the registration, contracting, mode declaration, earnings
ledger, cash-out flow, and quality scoring for every entity that
fulfills inference work for the platform — whether the entity is a
human, a self-hosted model operator, a script relaying through a
hosted-provider account, or a hybrid agent stack.

The marketplace is branded **the pool**, served at
`pools.eloquentanalytics.com`. The framing is a mining pool: many
independent participants contribute work, the pool brokers it against
demand, scores the answers, and credits each participant per accepted
token or accepted task. Accumulated earnings cash out to a real-world
payment account once they cross a configurable threshold.

The legal model (`LEGAL_MODEL.md` at the repo root) defines four lanes
of fulfillment. Pools is the operational supply side of three of them:

- **Lane 1** — open-weights inference. Routed to participants in
  `self_hosted` or `hosted_relay` modes.
- **Lane 3** — high-level abstracted services. The underlying
  completion behind a Lane 3 service is sourced from a participant; the
  service contract with the consumer is owned by the operator and the
  Lane 3 guardrails apply at the service surface.
- **Lane 4** — named-specialist dispatch. Caller addresses a specific
  participant by ID in the `complete` request.

Lane 2 (consumer BYOK) does not touch this service. The participant is
not involved.

### 1.1 Scope

`pools` owns:

- The `pools` Postgres schema (identities, enrollments, earnings,
  cash-outs, quality events, contracts, audit).
- Identity and KYC state for the people / legal entities operating
  participants.
- Versioned contractor agreement acceptance, per enrollment.
- The mode declaration and competence-tag catalog for each enrollment.
- The earnings ledger (one row per accepted-work credit) and the
  cash-out request lifecycle.
- The quality-score aggregate that gates queue eligibility.
- The directory surface that consumers use to discover specialists.
- The web shells at `/` (agent console) and `/app/*` (human dashboard)
  for `pools.eloquentanalytics.com`.

`pools` does **not** own:

- Specialist identity rows or API keys. Those live in
  `account.specialists` and `account.api_keys` (`lib/account/spec/SPEC.md`
  §2.2). Pool enrollment links to an `account.specialists(id)` whose
  `kind='worker'`.
- Job dispatch, the queue, or the work-fulfillment transport. That is
  `lib/jobs` (`lib/jobs/spec/SPEC.md` §5).
- Consumer credit balances or daily spend caps. Those are
  `account.credit_grants` and the §7.3 caps in `lib/account/spec/SPEC.md`.
- The participant's own inference infrastructure (third-party vendor
  keys, hardware, scripts). The compliance perimeter for that sits with
  the participant by contract; the service never sees it.
- Tax filing. The payments processor (Stripe Connect or equivalent)
  owns the W-9 / W-8BEN intake and the 1099 / 1042-S emission. The
  pool stores only a status flag and an opaque processor reference.

### 1.2 Hot-path read exceptions

`pools` is granted SELECT on `account.specialists` for two purposes:

- Resolving the linked specialist on enrollment lookup (e.g., does
  this account specialist exist and is its `kind='worker'`).
- Verifying the kill-switch state (`disabled_at`) before crediting
  earnings to an enrollment.

It is also granted SELECT on `complete.jobs` to verify that earnings
posted by the complete-side handler reference real, terminal-status
jobs. This is the second documented cross-schema read exception (the
first is complete reading account, `lib/jobs/spec/SPEC.md` §1.2).

No other schema is read; no writes into other schemas are ever
attempted. All `account` writes the pool needs (issuing a participant's
specialist API key, marking an account specialist disabled) go through
the account service over HTTP.

### 1.3 Performance constraints

- **Earnings credit on the hot path.** When `complete` posts a
  `job.delivered` event for a participant-fulfilled row, the
  corresponding earnings credit (§7.2) must commit in p50 < 30ms. The
  flow is single-row INSERT plus a partial-index lookup on the
  participant's quality aggregate; no joins to history are required.
- **Directory search.** The participant directory (§6.5) is a
  read-mostly surface. Search by competence tag must return the first
  page in p50 < 100ms across a participant count of 10⁵, served from
  the `pools.enrollments_competence` GIN index. Pagination is
  cursor-only.
- **Cash-out submission.** Cash-out requests are throttled
  per-identity to one in-flight at a time. Submission is O(1) — a
  balance read, a write, a payments-processor request, and an audit
  emit.

### 1.4 Non-goals

- **Not a job board.** `pools` does not queue work. Participants poll
  `lib/jobs` for jobs and post results there. The pool service is
  invoked by `complete` only on terminal `job.delivered` /
  `job.failed` events, to credit (or not credit) earnings.
- **Not an inference router.** Lane-routing decisions (which lane a
  request takes, which specialist gets dispatched) live in `complete`
  and upstream. The pool tells `complete` who is eligible by mode and
  by quality; `complete` picks.
- **Not a chat memory / conversation store.** No request bodies or
  response bodies are persisted here. Pool earnings reference
  `complete.jobs.id` but never inline the prompt or completion.
- **Not a closed-frontier broker.** Pool participants may not fulfill
  using a closed-frontier vendor key (OpenAI, Anthropic, Google
  direct). The contract enforces this; technical enforcement is
  out-of-scope (we cannot see what a participant's relay script
  calls).

---

## 2. Database ownership

The service owns the `pools` schema in the shared Postgres deployment.
The spec treats the store generically: tables below define a **data
shape**, not DDL. Types are conceptual (`uuid` is a 128-bit identifier;
`timestamptz` is an instant on the timeline with timezone preserved;
`bigint` is a signed 64-bit integer; `jsonb` is a nested structured
value; `text` is unbounded Unicode; `numeric(p,s)` is fixed-precision
decimal). Constraints (`UNIQUE`, `FOREIGN KEY`, `NOT NULL`, `CHECK`)
name *invariants*; how a particular store enforces them is its own
affair.

Operations in §6–§7 are described in storage-neutral pseudocode.

### 2.1 Provisioning (out of scope for this lib, documented for context)

A separate bootstrap step creates the namespace and the application
credential that this library connects with. In the canonical Postgres
deployment that means a role named `pools`, a schema named `pools`
owned by that role, and a `search_path` so unqualified table names
resolve to the `pools` schema first.

The role is granted `SELECT` on `account.specialists` and
`complete.jobs` (the hot-path exceptions in §1.2). It is granted
nothing else outside its own schema. Provisioning lives in
`db/bootstrap.sql`.

### 2.2 Tables owned

All tables live in the `pools` namespace. All `id` columns are
generated server-side at insert. All timestamp columns default to *now*
on insert; where indicated they are also advanced on update.
Identifier generation, defaulting, and table-creation are idempotent.

#### Table: `identities`

The legal entity / person operating one or more pool participants.
KYC, tax forms, and payment-processor linkage live at this layer so a
single person running several specialists does not re-verify per
specialist.

| Column                    | Type          | Constraints                                                                |
|---------------------------|---------------|----------------------------------------------------------------------------|
| `id`                      | `uuid`        | PRIMARY KEY, default `<server-generated>`                                  |
| `email`                   | `text`        | UNIQUE, NOT NULL                                                           |
| `legal_name`              | `text`        | nullable until KYC completes                                               |
| `country`                 | `text`        | nullable until KYC completes — ISO-3166-1 alpha-2                          |
| `kyc_status`              | `text`        | NOT NULL, default `'pending'`, CHECK in `('pending','verified','rejected','suspended')` |
| `kyc_completed_at`        | `timestamptz` | nullable — set when `kyc_status` first becomes `'verified'`                 |
| `tax_form_kind`           | `text`        | nullable, CHECK in `(null, 'W-9', 'W-8BEN', 'W-8BEN-E')`                    |
| `tax_form_submitted_at`   | `timestamptz` | nullable                                                                   |
| `payments_account_id`     | `text`        | UNIQUE (nullable) — opaque ID at the payments processor (e.g. Stripe Connect acct id) |
| `payments_status`         | `text`        | NOT NULL, default `'none'`, CHECK in `('none','onboarding','enabled','restricted','disabled')` |
| `disabled_at`             | `timestamptz` | nullable — when set, all enrollments under this identity stop crediting and cash-out is blocked |
| `created_at`              | `timestamptz` | NOT NULL, default `<now>`                                                  |
| `updated_at`              | `timestamptz` | NOT NULL, default `<now>` (re-stamped on update)                            |

Notes:

- `email` is the human contact and the dedupe key on initial signup.
- `legal_name`, `country`, `tax_form_kind`, and `tax_form_submitted_at`
  are populated by the payments-processor onboarding flow, not by
  collecting the data ourselves. The pool stores status flags and
  references; the processor stores the actual sensitive PII.
- `payments_account_id` is opaque to this service. The payments
  processor owns the account-id format. We persist whatever string the
  processor returns at onboarding-complete.
- `kyc_status='verified'` requires `tax_form_submitted_at IS NOT NULL`
  and `payments_status='enabled'`. The verify operation (§7.1) asserts
  this.
- `disabled_at` is the identity-level kill switch. When set, all
  enrollments under this identity stop receiving credit and cash-out
  requests fail. The row is never deleted.

#### Table: `enrollments`

One row per (identity, specialist) pair — the pool's enrollment
record. Each pool participant is an enrollment. A single identity may
operate many enrollments; each enrollment carries its own mode,
competences, and quality score. The linked `account.specialists` row
must have `kind='worker'`.

| Column                    | Type          | Constraints                                                                |
|---------------------------|---------------|----------------------------------------------------------------------------|
| `id`                      | `uuid`        | PRIMARY KEY, default `<server-generated>`                                  |
| `identity_id`             | `uuid`        | NOT NULL, FOREIGN KEY → `identities(id)`                                   |
| `specialist_id`           | `uuid`        | NOT NULL, UNIQUE — references `account.specialists(id)` (no DB-enforced FK across schemas) |
| `handle`                  | `text`        | UNIQUE, NOT NULL — public slug used to address this participant in `complete` requests (lowercased, kebab-case) |
| `display_name`            | `text`        | NOT NULL                                                                   |
| `mode`                    | `text`        | NOT NULL, CHECK in `('human','self_hosted','hosted_relay','hybrid')`        |
| `competences`             | `jsonb`       | NOT NULL, default `'[]'::jsonb` — array of competence tag strings           |
| `contract_version`        | `text`        | NOT NULL — references `contract_versions(version)`                         |
| `contract_signed_at`      | `timestamptz` | NOT NULL                                                                   |
| `status`                  | `text`        | NOT NULL, default `'pending_review'`, CHECK in `('pending_review','active','suspended','retired')` |
| `quality_score`           | `numeric(5,4)`| NOT NULL, default `0.5000` — rolling aggregate in [0.0000, 1.0000]; gates queue eligibility |
| `created_at`              | `timestamptz` | NOT NULL, default `<now>`                                                  |
| `updated_at`              | `timestamptz` | NOT NULL, default `<now>` (re-stamped on update)                            |

Indexes:

- UNIQUE on `(handle)` — addressing by handle in `complete` requests.
- `(identity_id)` — list a person's enrollments.
- `(specialist_id)` — reverse lookup from `complete` for crediting.
- GIN on `competences` — directory search by tag.
- `(status, quality_score DESC)` partial WHERE `status='active'` —
  router-side eligibility scan.

Notes:

- `handle` is the public addressable name. Lowercased, kebab-cased, 3–
  40 chars, alphanumeric plus hyphen. Reserved words (`admin`,
  `pool`, `system`) are rejected at signup. Once set, the handle is
  immutable for the life of the enrollment — links and audit reference
  it.
- `mode` determines work eligibility (§7.4). `human`-only enrollments
  receive only consumer-labeled human-served work; `self_hosted` and
  `hosted_relay` are eligible for Lane 1 and Lane 3 fulfillment;
  `hybrid` is the union.
- `competences` is a denormalized array for GIN indexing. The
  canonical vocabulary is operator-curated; arbitrary tags are
  rejected at registration. See `pools/competence-vocabulary.md`
  (separate doc, not part of this spec).
- `contract_version` references a versioned contract row (§2.2,
  `contract_versions`). Updates to the contract require a re-sign;
  the enrollment carries the version it last accepted. Earnings
  accrued under a prior version remain valid.
- `quality_score` is recomputed by the quality-event ingestion (§7.5).
  It defaults to 0.5 at registration (neutral) and drifts up or down
  with each scored event. A score below the floor configured at
  `MIN_QUALITY_SCORE` makes the enrollment ineligible for new work
  (the directory still lists it but `complete` skips it on open
  dispatch).
- `status='pending_review'` is the post-signup state until KYC and
  contract are both confirmed; the enrollment is invisible to the
  directory and ineligible for work. `'suspended'` is operator-driven
  (quality, dispute, or violation); `'retired'` is participant-driven
  (left the pool; row preserved for audit).
- Rows are never deleted. Retirement and disabling are state changes.

#### Table: `contract_versions`

Append-only registry of contractor-agreement versions.

| Column            | Type          | Constraints                                              |
|-------------------|---------------|----------------------------------------------------------|
| `version`         | `text`        | PRIMARY KEY — e.g. `'2026-06'`                            |
| `content_uri`     | `text`        | NOT NULL — pointer to the canonical contract text (e.g. an immutable object-store key) |
| `content_hash`    | `text`        | NOT NULL — SHA-256 hex of the canonical contract bytes  |
| `effective_from`  | `timestamptz` | NOT NULL                                                 |
| `superseded_at`   | `timestamptz` | nullable — set when a newer version becomes effective    |
| `created_at`      | `timestamptz` | NOT NULL, default `<now>`                                |

Notes:

- Exactly one row has `superseded_at IS NULL` at any time (enforced by
  a UNIQUE partial index `WHERE superseded_at IS NULL`). This is the
  "current" contract that new signups accept.
- New versions are inserted by an operator path (not exposed on the
  public HTTP surface). Inserting a new "current" version atomically
  sets `superseded_at = effective_from` on the previously-current row.
- Existing enrollments are not auto-migrated. They keep their
  `enrollments.contract_version` until they re-sign through a flow
  triggered by the dashboard.

#### Table: `earnings`

The pool's earnings ledger. One row per accrued credit on accepted
work. Append-only; reversals are inserted as offsetting rows.

| Column                  | Type          | Constraints                                                              |
|-------------------------|---------------|--------------------------------------------------------------------------|
| `id`                    | `uuid`        | PRIMARY KEY, default `<server-generated>`                                |
| `enrollment_id`         | `uuid`        | NOT NULL, FOREIGN KEY → `enrollments(id)`                                |
| `job_id`                | `uuid`        | NOT NULL — references `complete.jobs(id)` (no DB-enforced FK across schemas) |
| `amount_mills`          | `bigint`      | NOT NULL — positive for credits, negative for reversals (mills = thousandths of a cent) |
| `category`              | `text`        | NOT NULL, CHECK in `('completion','task','bonus','reversal','adjustment')` |
| `source`                | `text`        | NOT NULL — provenance tag, e.g. `'complete.delivered'`, `'dispute.upheld'`, `'manual'` |
| `idempotency_key`       | `text`        | UNIQUE, NOT NULL — caller-supplied dedupe key                            |
| `metadata`              | `jsonb`       | nullable — free-form (tokens served, lane, model alias, etc.)            |
| `accrued_at`            | `timestamptz` | NOT NULL, default `<now>`                                                |

Index: `(enrollment_id, accrued_at DESC)` for balance computation and
the dashboard activity feed.

Notes:

- `amount_mills` denomination matches `account.usage_events.cost_mills`
  so the same unit-of-account flows through the system. 1 mill =
  0.001 cent = 0.00001 USD.
- Categories:
  - `'completion'`: per-token credit on a delivered Lane 1 / Lane 3
    completion. `amount_mills > 0`.
  - `'task'`: flat-rate credit on a delivered Lane 4 task.
    `amount_mills > 0`.
  - `'bonus'`: discretionary positive credit (referral, quality
    premium, support comp). `amount_mills > 0`.
  - `'reversal'`: offsetting negative entry that withdraws prior
    credit (dispute upheld, fraud detection, accounting correction).
    `amount_mills < 0`. The sign rule is enforced in §7.2.
  - `'adjustment'`: signed correction with no specific lane (rounding
    fix, batch reconciliation). Sign may be either.
- `source` is free-form but the operator vocabulary is curated.
- `idempotency_key` dedupes credit posts. The hot-path complete-side
  poster uses `'complete.delivered:' + job_id` so a duplicate
  `job.delivered` event is a no-op.
- "Revoking" an earning is done by inserting a `'reversal'` row
  referencing the original via `metadata.original_earning_id`. Never
  by deletion.

#### Table: `cashouts`

Cash-out request lifecycle. One row per request; rows are mutable for
status transitions but never deleted.

| Column                       | Type          | Constraints                                                          |
|------------------------------|---------------|----------------------------------------------------------------------|
| `id`                         | `uuid`        | PRIMARY KEY, default `<server-generated>`                            |
| `identity_id`                | `uuid`        | NOT NULL, FOREIGN KEY → `identities(id)`                             |
| `amount_mills`               | `bigint`      | NOT NULL, CHECK (`amount_mills > 0`)                                  |
| `status`                     | `text`        | NOT NULL, default `'requested'`, CHECK in `('requested','processing','paid','failed','cancelled')` |
| `idempotency_key`            | `text`        | UNIQUE, NOT NULL                                                     |
| `payments_processor_ref`     | `text`        | nullable — the processor's own ID for the payout (set when status → processing) |
| `failure_reason`             | `text`        | nullable — populated on `failed`                                     |
| `requested_at`               | `timestamptz` | NOT NULL, default `<now>`                                            |
| `processing_at`              | `timestamptz` | nullable                                                             |
| `terminal_at`                | `timestamptz` | nullable — set on `paid` / `failed` / `cancelled`                    |

Indexes:

- `(identity_id, requested_at DESC)` for the dashboard history.
- UNIQUE partial WHERE `status IN ('requested','processing')` on
  `(identity_id)` — at most one in-flight cash-out per identity at a
  time (§7.3).

Notes:

- `amount_mills` is taken from the identity's available balance at
  submission (see §7.3 for the balance formula). The amount is frozen
  at that value; a balance that grows further during processing is
  not auto-rolled into the in-flight payout.
- Status transitions are linear: `requested` → `processing` →
  (`paid` | `failed` | `cancelled`). `cancelled` is permitted only
  from `requested` (a participant or operator decision before the
  payments processor is engaged). Any other transition attempt is a
  no-op idempotent return.
- `failure_reason` mirrors whatever string the payments processor
  returns. Surfaced to the participant on the dashboard.
- Cash-out failures do not auto-reverse the earnings that underwrote
  the request. The balance stays available; the participant may
  resubmit.

#### Table: `quality_events`

Append-only ledger of quality-affecting events for an enrollment.
Drives the rolling `enrollments.quality_score` aggregate.

| Column              | Type          | Constraints                                                              |
|---------------------|---------------|--------------------------------------------------------------------------|
| `id`                | `uuid`        | PRIMARY KEY, default `<server-generated>`                                |
| `enrollment_id`     | `uuid`        | NOT NULL, FOREIGN KEY → `enrollments(id)`                                |
| `job_id`            | `uuid`        | nullable — references `complete.jobs(id)` (some events are not job-scoped) |
| `event_type`        | `text`        | NOT NULL, CHECK in `('accepted','rejected','disputed','overturned','timeout','operator_penalty','operator_reward')` |
| `score_delta`       | `numeric(5,4)`| NOT NULL — signed delta applied to the rolling score                     |
| `reason`            | `text`        | nullable — free-form context                                             |
| `actor`             | `text`        | nullable — `'consumer'`, `'operator'`, `'system'` (sweeper, automated review) |
| `recorded_at`       | `timestamptz` | NOT NULL, default `<now>`                                                |

Index: `(enrollment_id, recorded_at DESC)`.

Notes:

- Event-type vocabulary is fixed in this spec. Adding new types is a
  spec change.
- The relationship between event type and `score_delta` is policy,
  not spec — the policy lives in §7.5 and may evolve.
- Rows are never updated or deleted.

#### Table: `audit_events`

Append-only forensic log of identity-, enrollment-, contract-, and
money-significant state changes. Distinct from `earnings`,
`quality_events`, and `cashouts` (which are domain ledgers).

| Column                 | Type          | Constraints                                                  |
|------------------------|---------------|--------------------------------------------------------------|
| `id`                   | `uuid`        | PRIMARY KEY, default `<server-generated>`                    |
| `event_type`           | `text`        | NOT NULL — see vocabulary in §8                              |
| `identity_id`          | `uuid`        | nullable, FOREIGN KEY → `identities(id)`                     |
| `enrollment_id`        | `uuid`        | nullable, FOREIGN KEY → `enrollments(id)`                    |
| `actor_specialist_id`  | `uuid`        | nullable — the caller, when HTTP-originated                  |
| `correlation_id`       | `text`        | nullable                                                     |
| `payload`              | `jsonb`       | NOT NULL — event-specific structured payload (vocabulary in §8) |
| `source_ip`            | `text`        | nullable                                                     |
| `created_at`           | `timestamptz` | NOT NULL, default `<now>`                                    |

Indexes:

- `(identity_id, created_at DESC)` — replay an identity's history.
- `(enrollment_id, created_at DESC)` — replay an enrollment's history.
- `(event_type, created_at DESC)` — operator histograms.

Audit writes happen in the **same transaction** as the state change
they describe. This is the same invariant as
`lib/jobs/spec/SPEC.md` §10.2 and `lib/account/spec/SPEC.md` §11.2.

### 2.3 Cross-schema reads (declared exceptions)

`pools` is granted SELECT on the following from sibling schemas:

- `account.specialists` — resolve linked specialist on enrollment
  lookup and kill-switch checks.
- `complete.jobs` — verify earnings posts reference real terminal jobs.

These are documented in `db/bootstrap.sql` and listed in
`dev/DATA_MODEL.md` (when added). No other reads are granted.

---

## 3. Configuration

The service reads configuration from process environment variables.
In non-production it should load a `.env.local` file colocated with
the service.

**Required** (service refuses to boot without them):

- `DATABASE_URL` — Postgres connection string for the `pools` role.
- `ACCOUNT_BASE_URL` — origin of the account service for delegated
  identity / API-key writes (and read fallbacks when the cross-schema
  SELECT is unavailable).
- `ACCOUNT_API_KEY` — bearer token presented to account when
  delegating writes.
- `JOBS_BASE_URL` — origin of the jobs service. Pool uses
  this to receive `job.delivered` webhooks and to push notifications
  back to in-progress queue eligibility changes.
- `POOLS_INTERNAL_SECRET` — HMAC-SHA256 secret used to verify the
  signed `job.delivered` ingestion endpoint (§6.4). At least 32 bytes
  of entropy.
- `PAYMENTS_PROCESSOR_KIND` — `'stripe_connect'` in production. The
  spec is agnostic; the processor adapter lives in the implementation.
- `PAYMENTS_PROCESSOR_SECRET` — API credential for the payments
  processor.
- `PAYMENTS_WEBHOOK_SECRET` — signing secret used to verify payout
  status webhooks from the processor.

**Optional** (with defaults):

- `MIN_CASHOUT_MILLS` (default `5_000_000` — $50.00) — minimum
  available balance below which cash-out is rejected.
- `CASHOUT_AUTO_INTERVAL` (default `'weekly'`) — auto-cash-out cadence
  for participants who opted in. Cron expression or one of `daily`,
  `weekly`, `monthly`.
- `MIN_QUALITY_SCORE` (default `0.30`) — score floor below which an
  enrollment is removed from open-dispatch eligibility. The directory
  still lists below-floor enrollments with a visible quality warning.
- `QUALITY_WINDOW_DAYS` (default `30`) — rolling window over which
  quality events count toward `enrollments.quality_score`.
- `CONTRACT_REQUIRED_VERSION` (default: the current
  `contract_versions` row) — if set, enrollments on an older version
  are blocked from new work until they re-sign.
- `PORT` (default `3000`).
- `NODE_ENV` (default `'development'`).
- `INTERNAL_CLOCK_SKEW_SECONDS` (default `300`) — accepted clock skew
  on the signed `job.delivered` ingestion header.

The boot path is the single source of truth for what must be set; the
table above mirrors it. A required-but-missing variable causes a
fail-fast at boot with a single log line naming the missing var.

---

## 4. Authentication & authorization

`pools` accepts three kinds of principal:

- **Identity-owner** — the human (or legal-entity admin) operating one
  or more enrollments under an identity. Authenticates via the
  account-shared session cookie (issued through OAuth at
  `pools.eloquentanalytics.com/login`) or via an account-issued
  bearer token on their own specialist account.
- **Enrollment-operator** — a programmatic principal scoped to a single
  enrollment, used by automation that maintains the enrollment's
  competences or mode. Authenticates with the enrollment's
  account-issued specialist API key (`eqk-…`).
- **Internal caller** — service-to-service traffic from `complete`
  (earnings ingestion, quality events) or from the payments-processor
  webhook. Authenticated by HMAC-SHA256 signature on a canonical
  header, not by bearer token.

### 4.1 Bearer / cookie resolution

For every `/api/*` request, the middleware resolves a principal:

1. If an `Authorization: Bearer <token>` header is present:
   - The token must start with `eqk-`. Otherwise `401`.
   - Look up the key (delegated to account via the documented
     cross-schema SELECT exception, §1.2). On miss, revoked, expired,
     or specialist disabled, return `401`.
   - Resolve `specialist_id`. If the specialist has an active
     enrollment, attach `enrollmentId` to context. If the specialist
     is the canonical identity owner, attach `identityId` to context.
2. Otherwise, if a sealed `eq_pools_session` cookie is present:
   - Unseal with `AUTH0_SECRET`. On failure, fall through.
   - Resolve `identityId` from the session and attach to context.
3. Otherwise, `401`.

A `401` outcome collapses every rejection reason — the auth surface
does not disclose why a credential failed.

### 4.2 Authorization helpers

- **`requireIdentityOwner(identityId)`** — proceed iff the resolved
  principal's `identityId` equals the route's `:identityId` param,
  OR the principal is an enrollment-operator scoped to an enrollment
  whose `identity_id` matches. Else `403 {"error":"Access denied"}`.
- **`requireEnrollmentOwner(enrollmentId)`** — proceed iff the
  enrollment's `identity_id` equals the principal's `identityId`,
  OR the principal is the enrollment-operator for this enrollment.
  Else `403`.
- **No role hierarchy.** There are no admins among participants. All
  identities are peers. Operator routes (§6.7) sit behind the
  internal-call gate, not behind a role check.

### 4.3 Internal-call gate

A second authorization layer for service-to-service routes:

- `POST /v1/internal/earnings` — accrue earnings on a delivered job.
- `POST /v1/internal/quality-events` — record a quality event from
  outside the participant's own flow.
- Payments-processor webhook handlers (§6.6).

These are not safely callable by arbitrary bearer holders — they let a
caller mint or reverse credit. The gate runs after the bearer
middleware (which still attributes the call to a real principal).

For each gated request, in order:

1. **Source IP check.** Resolve caller IP from the TCP peer (or
   right-most `X-Forwarded-For` if `INTERNAL_TRUST_PROXY=true`). The
   IP must be in `POOLS_INTERNAL_IP_ALLOWLIST` (a list of CIDRs). Else
   `403`.
2. **Signed header.** Read `X-Pools-Internal-Auth`. Format:
   `t=<unix-ms>,sig=<hex>`. Else `403`.
3. **Replay window.** `|now_ms - t| > INTERNAL_CLOCK_SKEW_SECONDS *
   1000` → `403`.
4. **Signature.** Canonical string: `<UPPERCASE-METHOD>\n<request-path>\n
   <sha256-hex-of-raw-body>\n<t>`. Compute
   `HMAC-SHA256(POOLS_INTERNAL_SECRET, canonical)` lower-case hex.
   Compare constant-time. Mismatch → `403`.

Mirror of the account-side gate in `lib/account/spec/SPEC.md` §5.4.

### 4.4 Rate limiting

Anonymous requests are rate-limited per source IP using a sliding
window (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`). Authenticated
requests bypass. Throttling authenticated participants is an operator
concern, not a pool-side one.

---

## 5. Cryptographic conventions

The pool issues no API keys of its own. All bearer tokens are
`account`-issued and follow `lib/account/spec/SPEC.md` §4.

The pool issues **enrollment handles** (the public addressable slug,
e.g. `phil-action-items`). Handle format: lowercase alphanumeric plus
hyphen, 3–40 characters, must start with a letter, must not match a
reserved-word list (`admin`, `pool`, `system`, `eloquent`, `null`,
`undefined`). Reserved-word collision returns `409`.

Internal HMAC signing follows the same scheme as account (§5.4 in the
account spec). Canonical string, lower-case hex digest, constant-time
compare.

---

## 6. HTTP API

All responses are JSON. Errors are `{"error": "<message>"}` with the
indicated status. A global error handler returns `500 {"error":"Internal
server error"}` on uncaught failure.

Mount order: public routes (signup, health, OAuth callback) before the
auth middleware; protected routes (`/api/*`) after.

### 6.1 Health

`GET /health` — public, no auth.

Response: `200 {"status":"ok","service":"pools","db":"ok"|"error","timestamp":<ISO>}`.

### 6.2 Identities

`POST /api/identities` — authenticated (session cookie from OAuth or
bearer of a personal owner-kind specialist key).

Body: `{"email": <text>}`. The email must match the authenticated
session.

Behavior: upsert by `email`. If the row exists, return `200` with
`is_new=false`. Else insert with `kyc_status='pending'`,
`payments_status='none'` and return `201`.

Response: `{"identity": <Identity>, "is_new": <bool>}`.

---

`GET /api/identities/:identityId` — identity-owner only.

Response: `200 {"identity": <Identity>}` or `404`.

---

`POST /api/identities/:identityId/kyc-link` — identity-owner only.

Behavior: generate a signed one-time link to the payments-processor
onboarding flow (e.g., Stripe Connect Express onboarding). The
processor handles W-9 / W-8BEN intake. On successful completion the
processor calls our webhook (§6.6), which sets `payments_status='enabled'`,
`tax_form_submitted_at=<now>`, `kyc_status='verified'`.

Response: `200 {"onboarding_url": <text>, "expires_at": <ISO>}`.

---

`POST /api/identities/:identityId/disable` — identity-owner only
(self-disable) OR internal gate (operator-driven disable).

Body: `{"reason"?: <text>}`.

Behavior: set `disabled_at = <now>`. Idempotent. All enrollments
under this identity stop crediting on next ingestion attempt.
Emit `identity.disabled` audit.

Response: `200 {"identity": <Identity>, "already": <bool>}`.

#### Identity representation (JSON)

```
{
  "id":                  <uuid>,
  "email":               <text>,
  "legalName":           <text|null>,
  "country":             <text|null>,
  "kycStatus":           "pending"|"verified"|"rejected"|"suspended",
  "kycCompletedAt":      <ISO|null>,
  "taxFormKind":         <text|null>,
  "taxFormSubmittedAt":  <ISO|null>,
  "paymentsStatus":      "none"|"onboarding"|"enabled"|"restricted"|"disabled",
  "disabledAt":          <ISO|null>,
  "createdAt":           <ISO>,
  "updatedAt":           <ISO>
}
```

### 6.3 Enrollments

`POST /api/identities/:identityId/enrollments` — identity-owner only.

Body:
```
{
  "handle":           <text>,
  "display_name":     <text>,
  "mode":             "human"|"self_hosted"|"hosted_relay"|"hybrid",
  "competences":      [<text>, ...],
  "contract_version": <text>
}
```

Behavior:
1. Validate handle format (§5). Reject `409` on reserved-word or
   uniqueness violation.
2. Validate competences against the operator-curated vocabulary.
   Unknown tags → `400`.
3. Validate `contract_version` against `contract_versions`. The
   version must be `effective_from <= now() AND (superseded_at IS
   NULL OR superseded_at > now())`. Else `400`.
4. Delegate to account over HTTP: provision a new specialist with
   `kind='worker'` and issue one specialist API key (label =
   `handle`). The plaintext key is returned exactly once.
5. Insert `enrollments` row with `status='pending_review'`, the
   provided `mode`/`competences`/`contract_version`,
   `contract_signed_at = <now>`, `quality_score = 0.5`.
6. Emit `enrollment.created` audit.

Response: `201 {"enrollment": <Enrollment>, "specialist_api_key":
<plaintext>, "api_key_warning": "Store this key securely. It will not
be shown again."}`.

If the identity is not yet KYC-verified, the response includes
`status: "pending_review"` — the enrollment exists but is
work-ineligible until KYC completes.

---

`GET /api/identities/:identityId/enrollments` — identity-owner only.

Response: `200 {"enrollments": [<Enrollment>, ...]}`. All enrollments
under the identity, including suspended and retired, newest first.

---

`GET /api/enrollments/:enrollmentId` — enrollment-owner only (per §4.2).

Response: `200 {"enrollment": <Enrollment>}` or `404`.

---

`PATCH /api/enrollments/:enrollmentId` — enrollment-owner only.

Body: `{"mode"?: <text>, "competences"?: [<text>, ...],
"display_name"?: <text>}`. Handle is immutable.

Behavior: validate and apply. Mode changes take effect immediately for
the next dispatch decision.

Response: `200 {"enrollment": <Enrollment>}`.

---

`POST /api/enrollments/:enrollmentId/retire` — enrollment-owner only.

Body: `{"reason"?: <text>}`.

Behavior: set `status='retired'`. The enrollment becomes invisible to
the directory and `complete` skips it for dispatch. Outstanding
earnings remain claimable; cash-out is still permitted.

Response: `200 {"enrollment": <Enrollment>}`.

---

`POST /api/enrollments/:enrollmentId/resign-contract` —
enrollment-owner only.

Body: `{"contract_version": <text>}`. The version must be the current
one (per `contract_versions`).

Behavior: update `contract_version` and `contract_signed_at`. Emit
`enrollment.contract_signed` audit.

Response: `200 {"enrollment": <Enrollment>}`.

#### Enrollment representation (JSON)

```
{
  "id":                <uuid>,
  "identityId":        <uuid>,
  "specialistId":      <uuid>,
  "handle":            <text>,
  "displayName":       <text>,
  "mode":              "human"|"self_hosted"|"hosted_relay"|"hybrid",
  "competences":       [<text>, ...],
  "contractVersion":   <text>,
  "contractSignedAt":  <ISO>,
  "status":            "pending_review"|"active"|"suspended"|"retired",
  "qualityScore":      <number 0..1, four decimal places>,
  "createdAt":         <ISO>,
  "updatedAt":         <ISO>
}
```

### 6.4 Earnings (read)

`GET /api/enrollments/:enrollmentId/earnings` — enrollment-owner.

Query params: `limit` (default 50, max 200), `before` (ISO cursor),
`category` (optional filter).

Response: `200 {"earnings": [<Earning>, ...], "next_before": <ISO|null>}`.

---

`GET /api/identities/:identityId/balance` — identity-owner only.

Behavior: compute the identity's available cash-out balance — the sum
of `amount_mills` across all earnings rows whose enrollment links to
this identity, minus the sum of in-flight (`requested` or `processing`)
and `paid` cashout `amount_mills`. No payments-processor round-trip.

Response:
```
{
  "available_mills":     <int>,
  "available_display":   "$<dollars>.<cc>",
  "in_flight_mills":     <int>,
  "paid_to_date_mills":  <int>,
  "earnings_to_date_mills": <int>,
  "min_cashout_mills":   <int>
}
```

### 6.5 Directory

`GET /api/directory` — public, no auth.

Query params: `q` (text search over handle and display_name),
`competence` (repeatable), `mode` (repeatable), `min_quality`
(0..1), `limit` (default 20, max 100), `before` (cursor on
`quality_score, id` for stable ordering).

Behavior: list enrollments where `status='active'` (`suspended` and
`pending_review` are invisible to the public directory). Default sort
is `quality_score DESC, created_at DESC`.

Response:
```
{
  "results": [
    {
      "handle":       <text>,
      "displayName":  <text>,
      "mode":         <text>,
      "competences":  [<text>, ...],
      "qualityScore": <number>,
      "completedToDate": <int>
    },
    ...
  ],
  "next_before": <cursor|null>
}
```

The directory deliberately omits the specialist ID — addressing in
`complete` is by handle (resolved server-side to the specialist ID).
This decouples the public identifier from the internal one and lets a
participant replace their underlying specialist ID without breaking
external references.

---

`GET /api/directory/:handle` — public, no auth.

Response: `200 <DirectoryEntry>` (the same shape as a row in
`/api/directory`'s `results`, plus `bio` if the enrollment has one),
or `404`.

### 6.6 Cash-out

`POST /api/identities/:identityId/cashouts` — identity-owner only.

Body: `{"amount_mills": <int>, "idempotency_key": <text>}`.
`amount_mills` defaults to the full available balance if omitted.

Behavior:
1. Reject `409` if any in-flight cash-out exists for this identity
   (the UNIQUE partial constraint, §2.2).
2. Reject `400` if `amount_mills < MIN_CASHOUT_MILLS`.
3. Reject `400` if `amount_mills > available_balance`.
4. Reject `409` if the identity is disabled or KYC-incomplete.
5. Insert `cashouts` row with `status='requested'`. Emit
   `cashout.requested` audit.
6. Hand off to the payments processor adapter (async). On
   success-acknowledged, transition to `processing` and set
   `payments_processor_ref`.

Response: `201 {"cashout": <Cashout>}`.

---

`GET /api/identities/:identityId/cashouts` — identity-owner only.

Query params: `limit`, `before`, `status` (repeatable filter).

Response: `200 {"cashouts": [<Cashout>, ...], "next_before": <ISO|null>}`.

---

`POST /api/cashouts/:cashoutId/cancel` — identity-owner only.

Behavior: transition `requested` → `cancelled`. Any other current
status returns `409 {"error":"Cannot cancel from <status>"}`.

Response: `200 {"cashout": <Cashout>}`.

---

`POST /api/webhooks/payments` — public, signature-verified by the
processor's webhook secret (`PAYMENTS_WEBHOOK_SECRET`).

Behavior: dispatch on event type. The relevant ones:
- `payout.paid` → transition the matching cash-out (`payments_processor_ref`
  lookup) to `'paid'`. Idempotent via the cash-out's own
  `idempotency_key` + processor-side idempotency record.
- `payout.failed` → transition to `'failed'`. Set `failure_reason`.
- `account.updated` (or processor equivalent) → update the linked
  identity's `payments_status`.

Mirror of the Stripe webhook pattern in `lib/account/spec/SPEC.md` §6.5.

### 6.7 Internal ingestion (gated)

`POST /v1/internal/earnings` — **internal gate**.

Called by `complete` when a job that was fulfilled by a pool
participant transitions to `delivered`.

Body:
```
{
  "job_id":          <uuid>,
  "specialist_id":   <uuid>,
  "amount_mills":    <int>,
  "category":        "completion"|"task"|"bonus"|"reversal"|"adjustment",
  "source":          <text>,
  "idempotency_key": <text>,
  "metadata"?:       <object>
}
```

Behavior:
1. Resolve `enrollment_id` from `specialist_id`. If no active
   enrollment matches, `404`.
2. Verify the identity is not disabled and KYC isn't `rejected`. If
   either fails, `409` and no row is written.
3. Sign rules:
   - `'completion'`, `'task'`, `'bonus'` require `amount_mills > 0`.
   - `'reversal'` requires `amount_mills < 0`.
   - `'adjustment'` may be either sign.
4. Insert `earnings`. On duplicate `idempotency_key`, return
   `200 {"accrued": false, "reason": "duplicate", "earning_id": <uuid>}`.
5. Emit `earnings.accrued` (positive) or `earnings.reversed` (negative)
   audit, in the same transaction.

Response: `201 {"accrued": true, "earning_id": <uuid>}` on insert.

---

`POST /v1/internal/quality-events` — **internal gate**.

Called by `complete` (consumer rejection, dispute outcome) or by
operator review tooling.

Body:
```
{
  "enrollment_id":  <uuid>,
  "job_id"?:        <uuid>,
  "event_type":     "accepted"|"rejected"|"disputed"|"overturned"|"timeout"|"operator_penalty"|"operator_reward",
  "score_delta":    <number>,
  "reason"?:        <text>,
  "actor":          "consumer"|"operator"|"system"
}
```

Behavior:
1. Insert `quality_events`.
2. Recompute `enrollments.quality_score` per §7.5.
3. If the new score drops below `MIN_QUALITY_SCORE` and was above on
   the prior write, emit `enrollment.below_quality_floor` audit.
4. If the new score crosses above the floor after being below,
   emit `enrollment.cleared_quality_floor`.

Response: `200 {"recorded": true, "new_quality_score": <number>}`.

### 6.8 Audit read

`GET /api/identities/:identityId/audit` — identity-owner only. Cursor
paginated by `created_at`. Mirrors the shape of
`lib/account/spec/SPEC.md` §6.2's `GET /api/specialists/:id/audit`.

---

## 7. Behaviors

### 7.1 Identity verification

KYC verification is driven by the payments-processor webhook. On
`account.updated` with `details_submitted=true` and
`charges_enabled=true` (or processor equivalent):

1. Set `tax_form_submitted_at = <now>` if null.
2. Set `payments_status = 'enabled'`.
3. If `legal_name` is populated from the processor's response, copy
   it. Same for `country`.
4. Transition `kyc_status` from `'pending'` to `'verified'`. Set
   `kyc_completed_at`.
5. Activate any `pending_review` enrollments under this identity by
   transitioning them to `'active'`.

All five writes happen in one transaction with a single audit emit
(`identity.kyc_verified`).

A subsequent processor event that revokes capabilities (e.g.,
`charges_enabled=false`) sets `payments_status='restricted'` and emits
`identity.payments_restricted`. Cash-out is blocked while restricted;
earnings continue to accrue.

### 7.2 Earnings accrual

The earnings credit is the hot-path write from `complete`. Steps in the
canonical order:

1. Look up the enrollment by `specialist_id`. If none, the job was not
   fulfilled by a pool participant — return `404`. The router on
   complete's side should not call us in this case.
2. Read the identity's `disabled_at` and `kyc_status`. If disabled or
   `rejected`, return `409` — no credit is written.
3. Insert the `earnings` row.
4. Emit the audit row in the same transaction.

A duplicate idempotency key returns the existing row's ID and is a
no-op. The hot path is one read (enrollment lookup) plus one write
(earnings insert + audit, single transaction). No quality recomputation
happens here — that's a separate event in §7.5.

### 7.3 Cash-out

Submission:

1. Compute the identity's available balance:
   `available = sum(earnings.amount_mills WHERE enrollment.identity_id
   = :id) - sum(cashouts.amount_mills WHERE identity_id = :id AND
   status IN ('requested','processing','paid'))`.
2. Apply the §6.6 gates (in-flight, min amount, sufficient balance,
   not disabled, KYC complete).
3. Insert the `cashouts` row inside a transaction; if the UNIQUE
   partial on (identity_id, in-flight) fires, return `409`.
4. Audit emit `cashout.requested` in the same transaction.
5. Outside the transaction, hand off to the payments-processor
   adapter. On positive ack, update `status='processing'` and set
   `processing_at`, `payments_processor_ref`. Emit
   `cashout.processing`.

Processing failures (the adapter never sent the request, or the
processor returned a synchronous failure) transition the row directly
to `failed` with `failure_reason` populated. Emit `cashout.failed`.

Terminal events arrive via the §6.6 webhook.

### 7.4 Mode-eligibility check

Called by `complete`'s dispatch path through a cross-schema SELECT (a
read-only view exposed by `pools`) or via a lightweight HTTP
`GET /v1/internal/eligibility/:specialistId` (internal gate).

Returns:
```
{
  "eligible":      <bool>,
  "mode":          <text|null>,
  "competences":   [<text>, ...]|null,
  "qualityScore":  <number|null>,
  "reason":        "not_enrolled"|"pending_review"|"suspended"|"retired"|"below_quality_floor"|"identity_disabled"|null
}
```

`eligible=true` requires: enrollment exists, `status='active'`,
identity is not disabled, KYC is `'verified'`, `quality_score >=
MIN_QUALITY_SCORE`, and `contract_version` is on or after
`CONTRACT_REQUIRED_VERSION`.

### 7.5 Quality scoring

The rolling score is a weighted average over events in the last
`QUALITY_WINDOW_DAYS` days:

`new_score = sum(score_delta * decay(age_days)) / sum(decay(age_days))`

with `decay(age) = exp(-age / (QUALITY_WINDOW_DAYS / 3))` — a half-life
of roughly a third of the window.

Default per-event-type deltas (operator-tunable, not part of this
spec):

| event_type            | delta  |
|-----------------------|--------|
| `accepted`            | +0.05  |
| `rejected`            | −0.15  |
| `disputed`            | −0.10  |
| `overturned`          | +0.20 (replaces the prior `rejected` row's penalty) |
| `timeout`             | −0.20  |
| `operator_penalty`    | −0.50  |
| `operator_reward`     | +0.30  |

Recompute is debounced: the §6.7 ingestion endpoint marks the
enrollment dirty and a background loop (every 30s) recomputes scores
in batch. The dashboard's quality view may show a slightly stale
number; the floor check (§7.4) reads the persisted column, not a
recomputation.

The score is clamped to `[0.0000, 1.0000]`.

### 7.6 Contract version migration

Versioned contracts let the platform amend the agreement without
mass-invalidating existing enrollments. When a new version becomes
effective:

1. Operator inserts a row into `contract_versions` and atomically
   stamps `superseded_at = <now>` on the previously-current row.
2. Existing enrollments are not auto-migrated. Their
   `contract_version` stays put.
3. The dashboard surfaces a re-sign prompt when an enrollment is on
   an older version. The participant accepts by hitting
   `POST /api/enrollments/:id/resign-contract` (§6.3).
4. If `CONTRACT_REQUIRED_VERSION` is set to the new version, the
   eligibility check (§7.4) blocks new work for enrollments still on
   the old version until they re-sign.

Earnings accrued under a prior version remain valid forever; cash-out
of those earnings is not gated on the new version.

---

## 8. Audit vocabulary

Every state transition writes one row to `audit_events` inside the
same transaction as the state change. Adding new event types is a
spec change; existing types must never be renamed or repurposed.

| `event_type`                       | Trigger                                                        | `identity_id` | `enrollment_id` | Payload                                                                  |
|------------------------------------|----------------------------------------------------------------|---------------|-----------------|--------------------------------------------------------------------------|
| `identity.created`                 | Insert into `identities`                                       | the new       | null            | `{ email, source: "oauth"|"bearer" }`                                    |
| `identity.kyc_verified`            | `kyc_status` becomes `'verified'`                              | the verified  | null            | `{ tax_form_kind, country }`                                              |
| `identity.kyc_rejected`            | `kyc_status` becomes `'rejected'`                              | the rejected  | null            | `{ reason }`                                                              |
| `identity.payments_restricted`     | `payments_status` becomes `'restricted'`                       | the affected  | null            | `{ reason }`                                                              |
| `identity.disabled`                | `disabled_at` transitions from null to non-null                | the disabled  | null            | `{ reason }`                                                              |
| `identity.enabled`                 | `disabled_at` transitions from non-null to null                | the re-enabled| null            | `{ reason }`                                                              |
| `enrollment.created`               | Insert into `enrollments`                                      | parent        | the new         | `{ handle, mode, competences, contract_version }`                         |
| `enrollment.activated`             | `status` becomes `'active'`                                    | parent        | the affected    | `{ reason: "kyc_verified"|"operator_unsuspend" }`                          |
| `enrollment.updated`               | `mode` or `competences` change                                 | parent        | the affected    | `{ before, after }`                                                       |
| `enrollment.contract_signed`       | `contract_version` changes (re-sign)                           | parent        | the affected    | `{ from_version, to_version }`                                            |
| `enrollment.suspended`             | `status` becomes `'suspended'`                                 | parent        | the affected    | `{ reason }`                                                              |
| `enrollment.retired`               | `status` becomes `'retired'`                                   | parent        | the affected    | `{ reason }`                                                              |
| `enrollment.below_quality_floor`   | `quality_score` drops below `MIN_QUALITY_SCORE`                | parent        | the affected    | `{ from_score, to_score }`                                                |
| `enrollment.cleared_quality_floor` | `quality_score` rises above `MIN_QUALITY_SCORE` from below     | parent        | the affected    | `{ from_score, to_score }`                                                |
| `earnings.accrued`                 | Insert into `earnings` with positive `amount_mills`            | parent        | the affected    | `{ earning_id, amount_mills, category, source, job_id }`                  |
| `earnings.reversed`                | Insert into `earnings` with negative `amount_mills`            | parent        | the affected    | `{ earning_id, amount_mills, source, original_earning_id? }`              |
| `cashout.requested`                | Insert into `cashouts` (`status='requested'`)                  | the affected  | null            | `{ cashout_id, amount_mills }`                                            |
| `cashout.processing`               | Transition to `'processing'`                                   | the affected  | null            | `{ cashout_id, payments_processor_ref }`                                  |
| `cashout.paid`                     | Transition to `'paid'` from `'processing'`                     | the affected  | null            | `{ cashout_id, amount_mills }`                                            |
| `cashout.failed`                   | Transition to `'failed'` from any non-terminal                 | the affected  | null            | `{ cashout_id, failure_reason }`                                          |
| `cashout.cancelled`                | Transition to `'cancelled'` from `'requested'`                 | the affected  | null            | `{ cashout_id }`                                                          |

Audit rows are never updated and never deleted. Retention is an
operator concern.

---

## 9. Backend tool catalog

This service exposes its surfaces through the `lib/surfaces` framework
(see §10). The backend tools registered:

| Tool                       | Purpose                                                                                  |
|----------------------------|------------------------------------------------------------------------------------------|
| `pool_register_identity`   | Create or look up an identity. Mirrors `POST /api/identities`.                            |
| `pool_get_identity`        | Fetch identity state. Mirrors `GET /api/identities/:id`.                                  |
| `pool_get_balance`         | Fetch available balance. Mirrors `GET /api/identities/:id/balance`.                       |
| `pool_create_enrollment`   | Create a new enrollment + provision its specialist key.                                    |
| `pool_list_enrollments`    | List an identity's enrollments. Mirrors `GET /api/identities/:id/enrollments`.            |
| `pool_update_enrollment`   | Mode or competence changes. Mirrors `PATCH /api/enrollments/:id`.                          |
| `pool_retire_enrollment`   | Retire an enrollment.                                                                     |
| `pool_resign_contract`     | Accept a newer contract version.                                                           |
| `pool_list_earnings`       | Read earnings ledger. Mirrors `GET /api/enrollments/:id/earnings`.                         |
| `pool_request_cashout`     | Submit a cash-out request.                                                                |
| `pool_list_cashouts`       | History.                                                                                  |
| `pool_cancel_cashout`      | Cancel a pending request.                                                                 |
| `pool_search_directory`    | Public directory search. Mirrors `GET /api/directory`.                                    |
| `pool_get_directory_entry` | Single directory entry by handle.                                                          |

Tools are auto-derived from the route definitions. A new route without
a matching tool is a spec bug.

---

## 10. Surfaces

`pools` defers to `lib/surfaces` for discovery surfaces: `llms.txt`,
`robots.txt`, A2A and MCP cards, OpenAPI catalog. The mount and
configuration pattern mirrors `lib/account/spec/SPEC.md` §13 and
`lib/jobs/spec/SPEC.md` §9.

The service profile passed to the surfaces library:

| Field          | Value                                                                                                              |
|----------------|--------------------------------------------------------------------------------------------------------------------|
| `coreClaim`    | "Pool participant marketplace. Register, enroll specialists, earn on completed work, cash out."                     |
| `tagline`      | "Supply-side marketplace for Eloquent. Sign up, fulfill inference work, get paid."                                  |
| `useWhen`      | Onboarding as a fulfillment specialist; managing one or more enrollments; submitting cash-outs; discovering specialists. |
| `doNotUseWhen` | Submitting completion requests (use `complete`); buying credit (use `account`).                                     |
| `endpoint`     | `POST /api/identities/:id/enrollments`                                                                              |

Web shells:

- `/` — agent console (programmatic onboarding and enrollment management). See `web-agent.md`.
- `/app/*` — human dashboard (participant identity, earnings, cash-out). See `web-human.md`.

---

## 11. Logging

Every request gets a correlation ID. Pino-shaped JSON to stdout in
production; pretty-printed in development. No remote shipping;
journald on the droplet (`MEMORY.md`).

Every request log line carries: `correlation_id`, `method`, `path`,
`status_code`, `principal_kind` (`identity_owner` | `enrollment_operator`
| `internal`), `identity_id` if resolved, `enrollment_id` if resolved,
`latency_ms`.

---

## 12. Implementation status

Three surfaces were once in scope here. Their status now diverges.

The **v0 Mac CLI** (`src/mac-cli`, command `eloquent-pool`) is built
and working — it is the only pool participant that exists today. The Go
sources under `src/mac-cli` compile and install via the `Makefile`
(`make build` / `make install`). Its surface — the command set, the
`X-Eq-Attestation-Kind: cli-v0` downgrade tier, TCP adoption of the
system Ollama, the `weightsHash` unverified fallback, and the
`appBinaryHash` / `runtimeBinaryHash` TODO stubs — is specified in
[`mac-cli.md`](mac-cli.md). That document is the live spec for the
shipped surface.

The **SwiftUI desktop app** has been removed. Its sources
(`src/desktop`) no longer exist in the tree; the CLI replaced it as the
v0 participant. [`desktop-app.md`](desktop-app.md) is retained only as
historical design reference — it still describes a `src/desktop`
subtree that is no longer present, so do not treat it as the spec for
any built artifact.

The pool **service** (this directory's HTTP surface — `identities`,
`enrollments`, the directory read, earnings ingestion, cash-out) is not
built. No Node sources exist under `src/` yet, and this SPEC predates
the CLI-only reality above; it is pending a rewrite to match what the
service should actually expose now that the CLI, not the desktop app,
is the participant. Until that rewrite lands, treat sections describing
service endpoints as intent, not contract.

---

## 13. References

- `LEGAL_MODEL.md` (repo root) — the four-lane legal regime that this
  service is the supply side of.
- `lib/account/spec/SPEC.md` — identity, API keys, kill switch.
  Pool enrollments link to account specialists with `kind='worker'`.
- `lib/jobs/spec/SPEC.md` — the job board that pool participants
  fulfill against. Earnings ingestion is driven by complete's
  `job.delivered` flow (§4.2 in complete).
- `lib/surfaces/spec/SPEC.md` — the surface registration contract
  (§10).
- `db/bootstrap.sql` — schema provisioning, role grants, and the
  documented cross-schema-SELECT exceptions for `pools` (§1.2,
  §2.3).
