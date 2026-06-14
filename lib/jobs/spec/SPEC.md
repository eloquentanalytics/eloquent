# Jobs Library Specification

> **Banner — spec leads the implementation.** This spec is the rename
> target for the service currently deployed as `lib/complete`. The
> running service is still `lib/complete` (a frozen spec+test+src
> triple) until the rename implementation lands per
> [`RENAME.md`](./RENAME.md) in this directory. Until then, every
> behavioral statement below is satisfied by the lib/complete
> implementation under its old names (`complete` schema, `complete`
> role, `eloquentcomplete` package, complete.eloquentanalytics.com);
> this document is authoritative for the *target* names and for all
> behavior going forward. The rename changes no contract semantics —
> routes, status codes, body shapes, and the job state machine are
> unchanged from `lib/complete/spec/SPEC.md`.

Language-neutral specification for the `jobs` service in the Eloquent
monorepo. This document describes what the service *is* and *does* — not how
a particular language expresses it. An implementation in any language that
satisfies this spec is conformant.

This spec supersedes the legacy `TECHNICAL_SPECIFICATION.md` and
`IMPLEMENTATION_GUIDE.md` (today under `lib/complete/spec/`; they move
here with the directory rename). Those two documents predate the
migration to a pull-based job board and remain in `spec/` only until
their useful content is folded into this file. New behavior expectations
go here.

---

## 1. Purpose

The `jobs` service is the inference job board for the platform.

Callers send OpenAI-compatible chat-completion requests. Workers — LLM
clients of any provider, running anywhere, including paid API proxies
(OpenAI, Anthropic, OpenRouter), vLLM nodes, local models, and managed
batch APIs — **poll** the service for work, **claim** jobs with a lease,
run inference, and post the result back. The service is indifferent to
which worker runs which job. Workers volunteer; the server does not
dispatch.

The wire shape exposed to callers stays OpenAI-compatible. Under the hood
the request is persisted to Postgres, a worker picks it up, runs it, and
posts the result. The synchronous endpoint (`POST /v1/chat/completions`)
is a thin facade that posts a job and blocks on a long-poll until the
result is ready, or returns a `202` retry response if the wait budget
expires.

### 1.1 Scope

**Why this service is named `jobs` and not `complete`.** The service
specified here was originally named `complete`. The `complete` name is
being reassigned to a new orchestrator service that will layer
multi-model routing, retries, and policy on *top* of this job board.
The division of labor is deliberate:

- **`jobs` (this spec)** is the raw single-model post-and-wait
  primitive: one request, one bound worker specialist, one result. The
  sync facade `POST /v1/chat/completions` **stays with jobs** — it is
  nothing more than `postJob` + `waitForTerminal` over a single job
  row (§5.2), so it belongs to the board, not the orchestrator.
- **The future `complete` orchestrator** consumes jobs' HTTP surface
  the way any caller does. It does not reach into the `jobs` schema,
  does not get a private fast path, and is not specified here.

Nothing in this spec anticipates orchestrator features. If a behavior
looks like routing, fallback, or model selection, it is out of scope
(§1.4 "Not provider-aware").

`jobs` owns:

- The OpenAI-compatible synchronous chat-completion surface.
- The async job-submit / job-status / job-result surface (`/v1/jobs/*`).
- The worker-pull surface (`/v1/jobs/next`, heartbeat, result, release).
- The `jobs` Postgres schema (jobs, claims, audit, idempotency keys).
- The jobs-side audit ledger for every job lifecycle transition.

`jobs` does **not** own:

- Identity, API-key issuance, Stripe billing, credit balances, or daily
  spend caps. Those live in `account` (`lib/account/spec/SPEC.md`).
- Provider credentials, model metadata, or provider routing preferences.
  Workers carry their own provider credentials. Model metadata is
  registry-owned (see `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md` §
  "Target Shape"); the surface this service exposes is a model **alias**
  on the inbound request, not a provider model slug.
- Tool-call execution beyond shape preservation. `jobs` validates,
  persists, transports, and audits; it does not interpret tools or call
  surfaces. Surface routing is delegated to `lib/surfaces` (§9).

### 1.2 Key validation is HTTP-delegated to account

`jobs` does **not** validate API keys against `account.api_keys` /
`account.specialists` directly. Key validation is delegated over HTTP to
account's `POST /api/keys/lookup` (account `lib/account/spec/SPEC.md`
§6.3). Account is the **sole owner** of key validation: the lookup runs
account's canonical §5.2 hot-path resolution (prefix guard, single
LEFT JOIN, gate-collapse to one outcome) *and* performs the best-effort
`last_used_at` touch itself. `jobs` no longer issues any cross-schema
SELECT, and no longer makes a separate `last_used_at` touch call — the
lookup subsumes both (§4.5, §4.6).

The reason validation became HTTP-only (paradigm ruling): account's
`lookupApiKey` fires a fire-and-forget `last_used_at` UPDATE on every
hit, which makes key validation a **mutate** operation. Mutate operations
against another service's schema must go through that service's HTTP
surface, never a direct cross-schema statement. The old direct SELECT was
a read-shaped wrapper around what is, end to end, a mutating call.

> **Status: grant retirement deferred.** the jobs service's source no longer
> performs the `account.api_keys` / `account.specialists` SELECT. The
> matching `GRANT SELECT` in `db/bootstrap.sql` is now dead and should be
> revoked, but that is an architect-level follow-up tracked separately
> (it touches `db/bootstrap.sql`, outside this service's frozen triple).
> Until it lands the grant is harmless and unused.

All `account` writes that `jobs` needs (e.g. creating issued
caller keys, revoking service keys) are delegated over HTTP through the
shared `AccountClient` from `eloquentsurfaces/auth` (§6 of
`lib/surfaces/spec/auth.md`). This is the trinity contract: the owning
service is the single front door for both validation and writes.
`jobs` no longer ships a private account HTTP client — it adopts the
platform one, plus the key-lookup client described in §4.5.

### 1.3 Performance constraints

These constraints are first-class spec requirements, not aspirational
targets. Every choice in §2–§7 is sized for them.

- **Sync added latency.** `POST /v1/chat/completions` must add p50 < 50ms
  over the underlying worker's inference latency. Decomposed: ≤ 15ms for
  `postJob` (insert + idempotency check), ≤ 30ms for `waitForTerminal`
  polling jitter, ≤ 5ms for response transform. Workers that take longer
  than the wait budget cause a `202` retry response — that is not a
  failure of the latency goal.
- **Submission throughput.** `postJob` must be O(1) in queue depth. The
  partial-index strategy in §2.2 keeps the unclaimed-jobs lookup cheap
  even when the table holds millions of terminal-status rows. No cleanup
  cron is required for correctness.
- **Fetch contention.** The 1:1 specialist↔job binding (§2.2, §7)
  removes head-of-queue claim contention by construction: each pending
  row is visible to exactly one worker specialist, so workers
  authenticated as different specialists never see overlapping rows.
  The remaining ceiling is ordinary database load — WAL volume per job
  and connection-pool depth — covered in §7.4.
- **Result delivery.** v1 of this spec ships **GET-poll only** for result
  retrieval. The synchronous facade hides this behind a long-poll loop;
  external callers using `/v1/jobs/{id}` poll directly. Server-Sent
  Events and webhook push are explicitly deferred; the table shape and
  state machine in §6 do not preclude adding them, but no route in §5
  promises them today.

### 1.4 Non-goals

- **Not OpenAI's Batch API.** OpenAI's `/v1/batches` endpoint is a 24-hour
  SLA, 50%-discount, cost-reduction tier intended for offline workloads.
  `jobs` is the opposite: minutes-to-seconds turnaround targeted at
  interactive callers. The submit/poll/result triplet (§5) borrows OpenAI
  Batch's *vocabulary* (per-request idempotency keys, JSON request bodies
  persisted by the service, results retrievable by ID) but the SLA, the
  pricing model, and the input format (single JSON request, not JSONL
  batches) are different. Callers writing against `jobs` must not
  assume Batch-API semantics.
- **Not provider-aware.** `jobs` does not pick a provider, route by
  model capability, or fall back across providers. Those decisions live
  in the worker (which knows what model it is implementing) or, post-
  migration, in `agents` (`dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md`).
- **Not a chat memory or session store.** Each request is stateless from
  `jobs`'s point of view. Multi-turn conversation is the caller's
  responsibility.

---

## 2. Database ownership

The service owns the `jobs` schema in a shared Postgres deployment.
The spec treats the store generically: tables below define a **data shape**,
not DDL. Types are conceptual (`uuid` is a 128-bit identifier; `timestamptz`
is an instant on the timeline with timezone preserved; `bigint` is a signed
64-bit integer; `jsonb` is a nested structured value; `text` is unbounded
Unicode). Constraints (`UNIQUE`, `CHECK`, `NOT NULL`) name *invariants*; how
a particular store enforces them is its own affair.

Operations in §5–§7 are described in storage-neutral pseudocode. Where the
pseudocode says "atomically transition the oldest pending row bound to
this specialist," an implementation chooses how (the canonical Postgres
form is the single bound-`specialist_id` `UPDATE … WHERE id = (SELECT …
LIMIT 1)` in §7.1; another store would use an equivalent atomic-pick
primitive) as long as the operation preserves the named invariant.

### 2.1 Provisioning (out of scope for this lib, documented for context)

A separate bootstrap step creates the namespace and the application
credential that this library connects with. In the canonical Postgres
deployment that means a role named `jobs`, a schema named `jobs`
owned by that role, and a `search_path` so unqualified table names resolve
to the `jobs` schema first.

The role is granted `SELECT` on `account.api_keys` and `account.specialists`
(the hot-path exception in §1.2). It is granted nothing else outside its
own schema. Provisioning lives in `db/bootstrap.sql`.

### 2.2 Tables owned

All tables live in the `jobs` namespace. Yes, that means the canonical
job table is `jobs.jobs` when schema-qualified — the schema is named
for the service and the table is named for what it holds, and the
role's `search_path` (§2.1) means application SQL says just `jobs`.
All `id` columns are
generated server-side at insert. All timestamp columns default to *now*
on insert; where indicated they are also advanced on update. Identifier
generation, defaulting, and table-creation are idempotent: re-running
the bootstrap against an existing store is a no-op.

Earlier drafts described an `idempotency_replays` table for non-job
idempotent operations; it has been removed pending a concrete consumer.

#### Table: `jobs`

The canonical job record. One row per submitted chat-completion. Every
state transition is an `UPDATE` on this row. There is no separate "claim"
or "result" table; the lifecycle lives entirely on `jobs` plus an audit
row in §2.3. This trades a slightly wider row for far fewer cross-table
joins on the hot read path.

The row is bound at INSERT to exactly one caller (the billing root) and
exactly one worker specialist (the producer). Both bindings are sticky
for the row's lifetime — `caller_specialist_id` and `specialist_id` are
set once and never reset. There is no second-claimant scenario by design:
each row has exactly one eligible reader on the worker pull path (§5.4).

| Column                    | Type          | Constraints                                                                                                                  |
|---------------------------|---------------|------------------------------------------------------------------------------------------------------------------------------|
| `id`                      | `uuid`        | PRIMARY KEY, default `<server-generated>`                                                                                    |
| `caller_specialist_id`    | `uuid`        | NOT NULL — billing root for this job, resolved from auth (§4)                                                                |
| `specialist_id`           | `uuid`        | NOT NULL — the worker specialist bound to this row at INSERT. Sticky for life; sweeper repost does not clear it.              |
| `idempotency_key`         | `text`        | nullable — caller-supplied `Idempotency-Key` header value                                                                    |
| `request_hash`            | `text`        | NOT NULL — SHA-256 hex of the canonically-ordered request JSON (§5.3.3)                                                      |
| `request_json`            | `jsonb`       | NOT NULL — the validated request as a JSON document                                                                          |
| `status`                  | `text`        | NOT NULL, default `'pending'`, CHECK in `('pending','in_progress','delivered','failed','expired','cancelled')`               |
| `claimed_at`              | `timestamptz` | nullable — wall-clock of the most recent transition to `'in_progress'`                                                       |
| `claim_expires_at`        | `timestamptz` | nullable — lease deadline; the sweeper (§7.5) reposts jobs whose lease has lapsed. Liveness only, not concurrency control.   |
| `claim_heartbeat_at`      | `timestamptz` | nullable — wall-clock of the most recent heartbeat                                                                           |
| `result_json`             | `jsonb`       | nullable — the OpenAI-shaped response, set on terminal `'delivered'`                                                         |
| `error_json`              | `jsonb`       | nullable — the error envelope, set on terminal `'failed'` or `'expired'`                                                     |
| `deadline_at`             | `timestamptz` | NOT NULL — absolute wall-clock past which the job is considered `'expired'` (caller-overridable, default `now() + 600s`)     |
| `created_at`              | `timestamptz` | NOT NULL, default `<now>`                                                                                                    |
| `updated_at`              | `timestamptz` | NOT NULL, default `<now>` (re-stamped on every transition)                                                                   |

The `claim_expires_at` and `claim_heartbeat_at` columns are internal
liveness signals — the sweeper uses them to recover from worker crashes
mid-run. They are NOT concurrency control: nothing in §5–§7 races on the
lease, because the row has a single eligible reader (§7.1).

**Indexes:**

- `jobs_idem` UNIQUE on `(caller_specialist_id, idempotency_key)` WHERE
  `idempotency_key IS NOT NULL`. Powers idempotency-replay (§5.3.1) at
  O(log n). A unique partial index is the right enforcement: keys are
  per-caller, but `NULL` keys must not collide.
- `jobs_pending` on `(specialist_id, created_at)` WHERE
  `status = 'pending'`. The worker-fetch hot path scans this index in
  `fetchNext` (§7.1). The leading `specialist_id` column lets each
  worker pull *its own* rows directly without a heap scan; the
  `created_at` ordering preserves FIFO drain order within a bound
  worker's row set.
- `jobs_sweep` on `(deadline_at)` WHERE
  `status IN ('pending','in_progress')`. The sweeper (§7.5) scans this
  index every 5 s. Terminal-status rows are invisible to this index.

**Invariants:**

- `status = 'pending'` ⇔ `claim_expires_at IS NULL` AND
  `claim_heartbeat_at IS NULL`.
- `status = 'in_progress'` ⇔ `claim_expires_at IS NOT NULL`.
- `specialist_id` is set at INSERT and never reset. The sweeper (§7.5)
  clears the lease timestamps but leaves `specialist_id` intact.
- A terminal status (`'delivered'`, `'failed'`, `'expired'`, `'cancelled'`)
  is never followed by another transition. Once terminal, the row is
  read-only except for `updated_at`.
- `result_json IS NOT NULL` ⇔ `status = 'delivered'`. `error_json IS NOT
  NULL` ⇔ `status IN ('failed','expired')`.

#### Table: `audit_events`

The append-only audit ledger. One row per state-change transition emitted
inside the same `runInTx` as the state change itself (§10.2). This table is
read for operator inspection and for compliance reconstructions; the
system never reads it on a hot path.

| Column                   | Type          | Constraints                                                                            |
|--------------------------|---------------|----------------------------------------------------------------------------------------|
| `id`                     | `uuid`        | PRIMARY KEY, default `<server-generated>`                                              |
| `event_type`             | `text`        | NOT NULL — one of the vocabulary in §10.1                                              |
| `job_id`                 | `uuid`        | nullable — references `jobs(id)` for job-scoped events                                 |
| `actor_specialist_id`    | `uuid`        | nullable — the principal that triggered the event (NULL for sweeper-driven events)     |
| `correlation_id`         | `text`        | nullable — request correlation ID from `x-request-id` or generated                     |
| `payload`                | `jsonb`       | NOT NULL — event-specific structured payload (vocabulary in §10.1)                     |
| `created_at`             | `timestamptz` | NOT NULL, default `<now>`                                                              |

Indexes:

- `audit_events_job` on `(job_id, created_at)` — replay all events for a job.
- `audit_events_type_time` on `(event_type, created_at)` — operator
  histograms ("how many `job.abandoned` events in the last hour?").

`audit_events` rows are never updated and never deleted by the service.
Retention is an operator concern.

---

## 3. Environment configuration

The library expects the following process environment. Variables marked
**required** must be set or the boot path fails fast with a missing-var
error. Variables marked **optional** have documented defaults.

| Variable                      | Required | Default            | Purpose                                                                                          |
|-------------------------------|----------|--------------------|--------------------------------------------------------------------------------------------------|
| `DATABASE_URL`                | yes      | —                  | Postgres connection (`jobs` role). Must include `sslmode=require` for production.            |
| `ELOQUENT_API_KEY`            | yes      | —                  | Master key (prefix `eqk-`). Authorizes admin routes and is the service-to-service bearer.        |
| `MASTER_CALLER_SPECIALIST_ID` | yes      | —                  | The specialist UUID billed for requests authed by the master key.                                |
| `ACCOUNT_BASE_URL`            | yes      | —                  | Origin of the account service for delegated key writes (the shared `AccountClient`, §4.5).       |
| `ACCOUNT_API_KEY`             | yes      | —                  | Bearer token presented to account when delegating key writes.                                    |
| `ACCOUNT_INTERNAL_SECRET`     | conditional | —               | HMAC layer for account's internal-gated `POST /api/keys/lookup` (account §6.3 / auth.md §6.1). **Required** for issued (`eqk-`) key validation: without it the lookup cannot be signed and issued keys cannot be validated. **Optional** for a master-key-only deployment, where the only authenticated principal is the master bypass (§4.1) and no lookup is ever issued. Boot fails fast when `ELOQUENT_API_KEY` is unset is *not* affected; see §4.5 for the exact boot rule. |
| `KEY_CACHE_TTL_MS`            | no       | `60000`            | In-memory key-cache TTL fronting the HTTP lookup (`createKeyValidator` `cacheTtlMs`). One lookup round-trip per key per TTL window. Lower = faster revocation propagation, more lookup traffic to account. |
| `JOB_CLAIM_WINDOW_MS`         | no       | `30000`            | Default lease length granted on a successful claim. Workers extend it with heartbeats (§7.3).    |
| `JOB_DEADLINE_MS`             | no       | `600000`           | Default per-job overall deadline. Caller may override per-request (§5.3).                        |
| `JOB_SWEEP_INTERVAL_MS`       | no       | `5000`             | Wall-clock cadence of the lease/deadline sweeper (§7.5).                                         |
| `JOB_WAIT_BUDGET_MS`          | no       | `45000`            | Sync facade long-poll budget. Beyond this the facade returns `202 retry` (§5.2.2).               |
| `JOB_WAIT_POLL_INTERVAL_MS`   | no       | `250`              | Poll interval inside `waitForTerminal`. Trades latency for DB QPS.                               |
| `RATE_LIMIT_WINDOW_MS`        | no       | `60000`            | Rate-limit window for anonymous requests.                                                        |
| `RATE_LIMIT_MAX`              | no       | `60`               | Max requests per window per IP. Authenticated requests bypass (§4.4).                            |
| `PORT`                        | no       | `3000`             | HTTP listen port.                                                                                |
| `NODE_ENV`                    | no       | `'development'`    | Production mode gates a handful of logging-format choices (§11).                                 |

Variables added later as required (e.g. worker-credential gates) must be
listed here in the same PR they are first read in. The boot path is the
single source of truth for what must be set; this table mirrors it.

---

## 4. Authentication

> **Status (2026-06-11):** jobs does not yet enforce the `kind`
> discriminator. Until `account.specialists.kind` ships, every authed
> principal is treated as a caller and worker routes accept any authed
> principal. The contract below is the target shape.

`jobs` accepts two distinct kinds of principal:

- **Callers** — clients submitting completion requests. They present an
  `eqk-…` bearer token issued by the account service. Their specialist
  ID is the billing root for any job they post.
- **Workers** — claimer agents picking up posted jobs. They present an
  `eqk-…` bearer token issued by the account service against a
  specialist marked as a worker. They are not billed for the jobs they
  run; the caller is.

Both flows go through the same auth middleware. The discriminator is
the `kind` of the specialist behind the key (§4.2).

Auth is the shared `eloquentsurfaces/auth` module
(`lib/surfaces/spec/auth.md`), not a private jobs implementation.
One key-validator instance (master bypass, prefix guard,
`cacheTtlMs = KEY_CACHE_TTL_MS`, and an HTTP lookup against account's
`POST /api/keys/lookup` in place of the retired cross-schema SELECT —
§4.5) backs the middleware. There is no `last_used_at` touch hook: account
touches it itself while serving the lookup (§4.6). The validator's resolved principal is written to
the single sanctioned context key `eqAuth`, read everywhere through
`getAuth(c)`. The legacy per-service context keys (`eqAuthorized`,
`callerSpecialistId`, `isMaster`) are retired at adoption, not aliased:
`callerSpecialistId ≡ getAuth(c)?.specialistId`,
`isMaster ≡ getAuth(c)?.isMaster`, and "authorized" ≡ `getAuth(c) != null`.

### 4.1 Bearer token resolution

`createKeyValidator(...).validate(token)` reads
`Authorization: Bearer <token>` and resolves as follows (auth.md §3.2):

1. If `token` equals `ELOQUENT_API_KEY` (and it is set and non-empty),
   the request is authed as master with
   `specialistId = MASTER_CALLER_SPECIALIST_ID`, `isMaster = true`,
   short-circuiting before the prefix guard and the DB. Master is
   permitted to act as either a caller or a worker; it is the
   service-to-service identity used by polls and by integration tests.
   An unset/empty `ELOQUENT_API_KEY` means the master bypass does not
   exist (never an empty-string comparison).
2. Otherwise, the token must start with `eqk-` or it is rejected without
   any network call. A well-formed token is resolved by a single
   **HTTP lookup** against account's `POST /api/keys/lookup` (§4.5), not
   by a direct cross-schema query. Account runs its canonical §5.2
   resolution (prefix guard, single LEFT JOIN, gate-collapse) on the
   presented plaintext key and returns the verdict. Service keys
   (`specialist_id IS NULL`) resolve — account's LEFT JOIN does not drop
   them.
3. If the key is missing, revoked, expired, the specialist is disabled,
   or (for keys with a specialist) the owner is disabled, account returns
   `404 {valid:false}` — every rejection reason collapses to one outcome
   (no reason leakage). The validator turns that into a single `null` and
   the middleware turns that into `401 unauthorized`.
4. On a hit, account returns `200 {valid:true, specialistId, email,
   isOwner, keyId, keyPrefix}`. The validator maps this to
   `{ specialistId, email, isMaster:false, isOwner, method:"bearer" }`.
   Account touches `last_used_at` itself as part of serving the lookup
   (account §6.3) — jobs makes **no** separate touch call (§4.6).
5. If account is unreachable on a cache miss, the validator fails closed:
   the request gets `503` (§4.5). Verdicts already in the in-memory cache
   keep being served from within the TTL window even while account is
   down.
6. The specialist's `kind` (§4.2) determines whether the principal is a
   caller or a worker.

### 4.2 Specialist `kind` discriminator

This spec requires `account.specialists` to expose a `kind` column with
at least the values `'owner'`, `'agent'`, and `'worker'`. The first two
are the existing distinction in `lib/account/spec/SPEC.md` §2.2; the
third is the new principal type that this spec adds.

**This is a dependency on a separate account-spec change**, not a
schema jobs owns. Until account exposes `kind`, jobs falls back
to treating every authed principal as a caller (i.e. workers do not
exist). The worker-pull surface (§5.4–§5.6) is gated on `kind='worker'`
once the column lands.

A worker specialist has no `auth0_user_id`, no `stripe_customer_id`, no
billing role. It is a logical identity for a long-running claimer process
(or a fleet of them sharing the same key). Worker keys are revocable
the same way caller keys are; revocation is enforced inside the TTL of
the in-memory cache.

### 4.3 Authorization

- **Submit a job** (`POST /v1/chat/completions`, `POST /v1/jobs`):
  requires `kind IN ('owner','agent')` (caller). Master bypasses.
- **Read a job's status or result** (`GET /v1/jobs/{id}`,
  `GET /v1/jobs/{id}/result`): requires the requester's
  `caller_specialist_id` (or any ancestor in the owner chain) to match
  the row's `caller_specialist_id`. Workers cannot read jobs they did
  not claim.
- **Fetch a job** (`POST /v1/jobs/next`), **heartbeat** (`POST
  /v1/jobs/{id}/heartbeat`), **deliver a result** (`POST
  /v1/jobs/{id}/result`), **release a claim** (`POST
  /v1/jobs/{id}/release`): require `kind='worker'`. Master bypasses
  (master can also act as a worker in tests). The authenticated
  worker specialist must match the row's bound `specialist_id` (§2.2);
  this is enforced by the SQL WHERE clause on every state-change route.
- **Admin routes** (`/v1/admin/*`): require the master key.

### 4.4 Rate limiting

Anonymous (no `Authorization` header) requests are rate-limited per
source IP using a sliding `RATE_LIMIT_WINDOW_MS` window with a
`RATE_LIMIT_MAX` cap. Authenticated requests bypass the limiter (any
request with a resolved `getAuth(c)`) — the intent is to keep
open-internet probing cheap, not to throttle authenticated callers.
Throttling authenticated callers is a future account-side concern
(daily/monthly spend caps in `lib/account/spec/SPEC.md` §7.3), not a
jobs-side concern.

### 4.5 Platform-module adoption + the HTTP key-lookup client

`jobs` adopts `eloquentsurfaces/auth` (`lib/surfaces/spec/auth.md`)
for the middleware (`createAuthMiddleware`, `getAuth`), the OpenAI error
envelope, and the key-crypto prefix guard (`hasKeyPrefix`). What changed
at this revision is the **lookup leg**: the validator's per-key resolution
is an HTTP call to account's `POST /api/keys/lookup`, not a cross-schema
SELECT.

The validator is still a `KeyValidator` (the surfaces interface:
`validate(token) → AuthResult | null` plus `clearCache()`), and it
preserves the same master-bypass / prefix-guard / in-memory-TTL-cache
behavior the prior path had. It is **not** built on surfaces'
`createKeyValidator`, however: that factory hashes the token and hands its
`Sql` leg only the hash, whereas account's `POST /api/keys/lookup` is the
hashing owner and must receive the **plaintext** key (account §6.3).
jobs therefore ships its own small validator
(`src/auth/http-key-lookup.ts`) that reproduces the master-bypass /
prefix-guard / TTL-cache shell around a plaintext HTTP lookup, reusing
surfaces' `hasKeyPrefix` and `AuthResult`/`KeyValidator` types. This
validator lives in `jobs` and is not promoted into surfaces in this
change — doing so for cross-service reuse is a later task.

The mechanics:

- **Soft/hard split.** `/v1/*` mounts `createAuthMiddleware(validator,
  { required: false, errorBody })` (resolve-only — a presented token is
  validated and `eqAuth` set if valid, but a missing/invalid token does
  not 401 here), then a jobs-local `requireAuth` that hard-fails
  with the OpenAI envelope when `getAuth(c)` is unset. This preserves
  the pre-adoption two-phase shape (`resolveAuth` + `requireAuth`).
- **Master-key-unset enforcement.** When `ELOQUENT_API_KEY` is unset,
  the master bypass does not exist (auth.md §3.2) **and** the jobs
  service's `requireAuth` becomes a pass-through — enforcement is disabled
  entirely, matching the pre-adoption behavior where an unconfigured
  master key meant `/v1/*` was open. Configuring the master key turns
  enforcement on.
- **Error envelope.** The `errorBody` option keeps the jobs service's OpenAI
  shape `{"error":{"message":"Unauthorized","type":"authentication_error",
  "param":null,"code":null}}` with status 401, rather than the module's
  default `{"error":"..."}` body.
- **Cache.** `cacheTtlMs = KEY_CACHE_TTL_MS` (default 60 000) fronts the
  HTTP lookup with an in-memory TTL map, exactly as it fronted the SELECT
  before. One lookup round-trip per key per TTL window; both hits and
  misses are cached for the window. Revocation through the `AccountClient`
  calls `validator.clearCache()` so a key revoked on this instance is not
  served stale beyond the next lookup.
- **The lookup call.** On a cache miss for a well-formed `eqk-` token the
  adapter sends `POST {ACCOUNT_BASE_URL}/api/keys/lookup` with body
  `{"key": "<plaintext eqk-… token>"}`, signed with the same
  `X-Account-Internal-Auth` HMAC (`ACCOUNT_INTERNAL_SECRET`) and
  `Authorization: Bearer {ACCOUNT_API_KEY}` that the shared
  `AccountClient` uses for other internal-gated calls, plus an
  `X-Request-Id`. The plaintext key is sent (account is the hashing
  owner, account §6.3); jobs never hashes for the wire.
  - `200 {valid:true, specialistId, email, isOwner, keyId, keyPrefix}`
    → the validator resolves `{ specialistId, email, isMaster:false,
    isOwner, method:"bearer" }`.
  - `404 {valid:false}` → the validator resolves `null` → 401. The single
    404 is the looked-up key being invalid (collapsing every rejection
    reason); it is distinct from the jobs service's *own* bearer to account
    failing (a 401/403 from account's gate), which is a misconfiguration,
    not a caller-key rejection, and surfaces as §4.5's 503 below.
- **Fail-closed on account-unreachable.** If the lookup cannot reach
  account or account answers with anything other than `200`/`404` (a
  network error, a 5xx, or a 401/403 indicating the jobs service's own
  credentials are wrong), the adapter raises a typed
  account-unreachable error. the jobs service's `/v1/*` error boundary maps that
  to **`503`** with the OpenAI envelope (`type:"service_unavailable"`).
  This is the deliberate new failure mode: the pre-HTTP direct SELECT
  could not have an "account down" state, so fail-closed-503 (rather than
  401) is chosen so a transient account outage degrades to "try again",
  never to "your key is invalid". Cached verdicts (§4.5 Cache) keep
  serving within the TTL window, so an outage shorter than the TTL is
  invisible to already-seen keys.
- **`ACCOUNT_INTERNAL_SECRET` requirement.** Because the lookup is
  internal-gated, `ACCOUNT_INTERNAL_SECRET` is **required to validate
  issued (`eqk-`) keys**. A deployment that configures it can validate
  issued keys; one that does not can still run **master-key-only** (the
  master bypass never reaches account). The boot path wires the lookup
  adapter only when the secret is present; when it is absent, a
  presented issued key fails closed at the validator (resolves `null` →
  401) rather than attempting an unsignable lookup. The master path is
  unchanged in both cases.

#### 4.5.1 Deliberate behavior changes (auth.md §9)

Everything else is bug-for-bug compatible; these are the intended
changes at adoption:

1. **Service keys validate.** Keys with `specialist_id IS NULL` resolve
   (account's LEFT JOIN keeps them). Pre-adoption they collapsed to
   `revoked` in `rowToMetadata`.
2. **`last_used_at` becomes accurate** for jobs-only traffic —
   account touches it on every lookup hit (account §6.3). Previously a
   documented no-op, then a separate debounced touch call; now subsumed
   by the lookup (§4.6).
3. **Service-key revoke hits a real route.** `DELETE /v1/admin/keys/{id}`
   delegates to account's `DELETE /api/keys/:id`, which now exists
   server-side. Pre-adoption that route 404'd against account.
4. **Account-unreachable is a 503, not a 401.** New failure mode
   introduced by moving validation onto HTTP (see §4.5 fail-closed).

### 4.6 Retirement of the separate `last_used_at` touch

Before this revision the service (then named complete) fired a separate fire-and-forget
`accountClient.touchLastUsed(keyHash)` from the validator's `onValidKey`
hook, POSTing to account's `POST /api/keys/touch`. That call is **retired**:
account performs the `last_used_at` touch itself while serving
`POST /api/keys/lookup` (account §6.3), so a successful lookup already
records the touch. jobs no longer wires `onValidKey`, no longer calls
`touchLastUsed`, and no longer has a "degraded no-op without the secret"
branch for the touch — the touch's fate is now entirely account's, behind
the lookup. account's `POST /api/keys/touch` route remains
(deprecated-pending-migration on the account side) but jobs is no
longer a caller of it.

---

## 5. HTTP surface

All routes are under the `/v1` prefix. Routes are mounted on a Hono app;
each is registered with a `createRoute()` / `app.openapi()` pair so the
OpenAPI document at `/openapi.json` is the wire-source-of-truth and stays
in lockstep with the implementation. The status-code vocabulary below
applies uniformly across routes; deviations are called out per-route.

| Code  | Meaning                                                                        |
|-------|--------------------------------------------------------------------------------|
| `200` | The operation succeeded and the response body carries the result.              |
| `202` | The job was accepted but is not yet terminal. Response includes a retry hint.  |
| `400` | The request body or query failed schema validation.                            |
| `401` | The bearer token is missing, malformed, revoked, expired, or disabled.         |
| `403` | The principal is authenticated but not permitted (wrong `kind`, not owner).    |
| `404` | The job ID does not exist OR exists but the principal is not permitted to see it. (The two are merged to avoid leaking job existence.) |
| `409` | An idempotency key was reused with a different request body, OR a state-machine precondition failed (e.g. claiming a job that is no longer pending). |
| `422` | The request was schematically valid but semantically rejected (e.g. zero `max_tokens`, model alias unknown). |
| `503` | A downstream dependency is unavailable (DB down, account unreachable for a key write, or account unreachable for key validation on a cache miss — §4.5 fail-closed). |

### Read tools

The routes in this group observe state and have no side effects. The
functions backing them are importable read tools: sibling services may
call them in-process against the shared Postgres — cross-schema grants
are SELECT-only, so the database itself enforces read-only access.
Section numbering is preserved from the pre-reorganization layout so
existing cross-references remain valid.

### 5.1 `GET /health`

Unauthenticated. Returns `{ status, service, db, timestamp }`. `db` is
`"ok"` if `SELECT 1` against `DATABASE_URL` succeeded within the last
poll; `"error"` otherwise. When `db` is `"error"`, the HTTP status MUST
be `503`. Used by docker-compose health checks and the deploy
verification step (see `lib/account/.claude/skills/deploy-production.md`
for the pattern).

Status: v1 source still returns 200 in the degraded case; tracked under
Taskwarrior `complete D20-followup` (added 2026-06-11).


### 5.8 `GET /v1/jobs/{id}` — status

Auth: caller (owner of the job) or worker (the bound specialist).

Returns `200` with:

```json
{
  "id": "<uuid>",
  "status": "pending" | "in_progress" | "delivered" | "failed" | "expired" | "cancelled",
  "created_at": "<rfc3339>",
  "claimed_at": "<rfc3339-or-null>",
  "claim_expires_at": "<rfc3339-or-null>",
  "deadline_at": "<rfc3339>"
}
```

`request_json` and `result_json` are intentionally NOT included here.
This is the cheap status check; the result is fetched separately.


### 5.9 `GET /v1/jobs/{id}/result` — finished body

Auth: caller (owner of the job).

- `status='delivered'` → `200` with `result_json` as the body.
- `status='failed'` or `status='expired'` → echo the upstream error code
  with `error_json` as the body.
- `status IN ('pending','in_progress','cancelled')` → `409 conflict`
  with `{ "status": "<current>" }`.


### 5.11.1 `GET /v1/admin/jobs` — operator job inspector

Auth: master key only. Any non-master bearer (an issued `eqk-…` caller
or worker key) returns `401`. Session cookies are not accepted; this is
an operator-only endpoint.

Query parameters (all optional):

| Name                   | Type              | Notes                                                                                  |
|------------------------|-------------------|----------------------------------------------------------------------------------------|
| `status`               | repeatable string | One of the §6 enum values (`pending`, `in_progress`, `delivered`, `failed`, `expired`, `cancelled`). Multiple values OR. |
| `specialist_id`        | uuid              | Filter rows bound to this worker specialist.                                           |
| `caller_specialist_id` | uuid              | Filter rows submitted by this caller specialist.                                       |
| `before`               | rfc3339           | Cursor for pagination. Returns rows with `created_at < before`.                        |
| `limit`                | integer           | Default `50`, max `200`. Values above the max are clamped.                             |

Response on `200`:

```json
{
  "jobs": [<full JobRow>...],
  "next_before": "<rfc3339-or-null>"
}
```

Rows are returned newest-first (`ORDER BY created_at DESC`). The
`jobs` array contains the FULL row including `request_json` and
`result_json` — operator visibility is intentionally broader than the
caller-visible `GET /v1/jobs/{id}` response (§5.8), which omits both
bodies. This is an admin-only operator endpoint; customer-facing reads
stay scoped.

`next_before` is the `created_at` (rfc3339) of the last row in the
page when the page is full, so a follow-up GET with that value as
`before` paginates backward in time. When the page returns fewer rows
than `limit`, `next_before` is `null`.

- `400` on invalid query params: unknown `status` value, malformed
  uuid in `specialist_id` / `caller_specialist_id`, malformed `before`
  timestamp, negative or non-integer `limit`.
- `401` on any non-master bearer (or no bearer).

No total-count, no offset, no sort options — this is a cursor-only
operator tool, not a customer-paginated list.


### 5.11.2 `PATCH /v1/admin/jobs/{id}/clear-specialist` — operator specialist-binding reset

Auth: master key only. Any non-master bearer (an issued `eqk-…` caller
or worker key) returns `401`. Session cookies are not accepted; this is
an operator-only endpoint.

**Purpose.** An operator escape hatch to clear a stuck specialist binding
on a non-terminal job. When a job is `pending` or `in_progress` and its
bound specialist has died permanently — so the job cannot be re-claimed
or heartbeated to completion — an operator can call this endpoint to
reset the lease timestamps and return the job to a cleanly claimable
`pending` state. The same `specialist_id` binding remains in place: if
the specialist recovers, it can still claim the row via
`POST /v1/jobs/next`. Operators who need to re-bind to a *different*
specialist must cancel the job and re-submit with the new `specialist_id`.

**Preconditions for the state transition:**

- Job must exist → otherwise `404`.
- Job must be non-terminal (`status IN ('pending', 'in_progress')`) →
  a terminal job (`delivered`, `failed`, `expired`, `cancelled`) is
  rejected with `409`. Terminal state is immutable per §2.2 invariants;
  clearing a terminal job's lease columns is meaningless. The `409` body
  uses the standard OpenAI error envelope with `type: "conflict"` and a
  message that names the terminal status.

**State transition performed on a matching row:**

```
status              = 'pending'
claimed_at          = NULL
claim_expires_at    = NULL
claim_heartbeat_at  = NULL
updated_at          = now()
```

`specialist_id` is left unchanged (sticky binding, §2.2).

**Request:** no body required.

**Response on `200`:**

```json
{
  "id": "<uuid>",
  "status": "pending"
}
```

**Error responses:**

- `401` on any non-master bearer (or no bearer).
- `404` when the job ID is not found.
- `409` when the job is already in a terminal state
  (`delivered`, `failed`, `expired`, or `cancelled`).

**Audit emit:** `job.specialist_cleared` inside the same transaction as
the state change (§10.2).

Payload: `{ prior_status, specialist_id }` — `prior_status` records
whether the job was `pending` or `in_progress` before the reset;
`specialist_id` records the bound specialist whose lease the operator
cleared. The master principal is recorded in
`audit_events.actor_specialist_id` as `null` (master has no specialist
binding, consistent with the sweeper-driven audit pattern in §10.1).

The audit event table (§10.1) gains one new entry:

| `event_type`            | Trigger                                                   | Payload                            |
|-------------------------|-----------------------------------------------------------|------------------------------------|
| `job.specialist_cleared`| `PATCH /v1/admin/jobs/{id}/clear-specialist` (§5.11.2)    | `{ prior_status, specialist_id }`  |


### Mutate tools

The routes in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 5.2 `POST /v1/chat/completions` — sync facade

OpenAI-compatible. Accepts an OpenAI Chat Completions request body
plus the Eloquent-specific `specialist_id` extension (§5.3.2). The
service's role:

1. Authenticate (§4). Require caller `kind`.
2. Validate body against the OpenAI chat-completions schema (§5.2.4),
   with `specialist_id` as an additional required field. Reject unknown
   top-level keys conservatively (`422`); accept passthrough on nested
   provider-specific fields.
3. Compute `request_hash` from the canonically-ordered request JSON (§5.3.3).
4. Look up `(caller_specialist_id, Idempotency-Key)` in `jobs`:
   - Match with same hash → return the cached row's lifecycle as below.
   - Match with different hash → `409 conflict`.
   - No match → insert a new `jobs` row with `status='pending'` and
     `specialist_id` from the request body (§2.2).
5. `waitForTerminal` against the job ID up to `JOB_WAIT_BUDGET_MS`,
   polling at `JOB_WAIT_POLL_INTERVAL_MS`.
6. Translate the terminal state (or wait-budget expiry) to a response:

#### 5.2.1 `200` — `status='delivered'`

Return `result_json` verbatim with `Content-Type: application/json`.
The body is OpenAI-shaped (the worker is responsible for delivering an
OpenAI-shaped body; §5.6.1 validates this on receive).

Headers: `x-eq-job-id: <uuid>`, `x-eq-correlation-id: <id>`,
`x-eq-cache: <miss|hit>` (`hit` when idempotency replayed a cached row).

#### 5.2.2 `202` — pending past the wait budget

When `waitForTerminal` returns the row in a non-terminal state (still
`'pending'` or `'in_progress'` past the wait budget), return the pending
envelope with status `202`. This is **not** an error: the job is
healthy, the worker just hasn't delivered yet within the facade's
long-poll budget.

```json
{
  "id": "<job-uuid>",
  "object": "chat.completion.pending",
  "created": <unix-seconds>,
  "status": "pending",
  "retry_after_ms": <poll-interval-suggestion>,
  "status_url": "/v1/jobs/<job-uuid>"
}
```

`Retry-After` header is set to the same integer seconds. Callers may
re-POST with the same `Idempotency-Key` to long-poll again (the
idempotency-replay branch returns the same row into another wait
cycle), or `GET /v1/jobs/{id}` to poll directly. This envelope is
**not** the OpenAI Batch API's pending shape; OpenAI's batch flow is
the 24-hour-SLA tier documented in §1.4. The shape here is
Eloquent-specific.

Note: `504 gateway_timeout` is reserved for the `status='expired'` path
in §5.2.3 (the job's `deadline_at` was reached). Returning `504` for a
wait-budget-only timeout is wrong — the deadline hasn't been reached,
the worker is still allowed to deliver, and the caller's retry is well
defined. Conformant implementations MUST distinguish the two.

#### 5.2.3 Other terminal states

- `status='failed'`: return `502 bad_gateway` or the appropriate `4xx`
  echoed from `error_json` (workers map upstream errors to OpenAI's
  error envelope).
- `status='expired'`: return `504 gateway_timeout` with an OpenAI-shaped
  error envelope.
- `status='cancelled'`: return `410 gone`. (Earlier drafts considered
  `499`, which is non-standard and unsupported by our HTTP stack.)

#### 5.2.4 Request body contract

Step 2 of §5.2 validates the inbound body against the OpenAI
chat-completions schema before any job is posted. This subsection
pins what that schema accepts and what it rejects. The same contract
governs `POST /v1/jobs` (§5.3) — both surfaces post the same job and
share the validation.

**Accepted shape.** The validated request is an object with:

- `specialist_id` (`uuid`, **required**) — the Eloquent worker-binding
  extension (§5.3.2). A body without it, or with a non-uuid value, is
  rejected with `422`.
- `model` (`string`, **required**) — the model alias. A body without it
  is rejected with `422`.
- `messages` (**required**) — a non-empty array of message objects. Each
  message carries:
  - `role` — one of the four OpenAI roles `system`, `user`, `assistant`,
    `tool`. Any other role value is rejected with `422`.
  - `content` — either a plain `string`, OR an array of content parts
    each shaped `{ type: string, text: string }` with passthrough on
    extra part keys (so provider-specific part fields survive). `content`
    may be omitted on an `assistant` message that carries `tool_calls`,
    and on a `tool` message the OpenAI contract still requires `content`;
    the service does not enforce role-conditional content presence beyond
    requiring that, when present, `content` is one of the two accepted
    shapes.
  - `name`, `tool_call_id`, `tool_calls`, `reasoning_content` — optional
    passthrough fields preserved verbatim.
  - Unknown message-level keys pass through (nested passthrough; the
    conservative-rejection rule is **top-level only**).
- `tools` (optional) — array, passed through verbatim (tool definitions
  are not interpreted here; §1.1).
- `tool_choice` (optional) — passed through verbatim.
- `web_search_options` (optional) — object, passed through verbatim.
- `reasoning_effort` (optional) — one of `none`, `low`, `medium`, `high`.
  Any other value is rejected with `422`.
- `temperature`, `max_tokens` (optional `number`), `stream` (optional
  `boolean`) — passed through verbatim.

**Top-level unknown-key rejection (`422`).** Unlike the pre-restoration
schema, the request object does **not** silently accept arbitrary
top-level keys. A body carrying a top-level key outside the set above
(e.g. a typo'd `mdoel`, a stray `frequency_penality`, or an unrecognized
extension) is rejected with `422` and the OpenAI error envelope
(`type: "invalid_request_error"`). This is the conservative-rejection
mandate of §5.2 step 2 made enforceable: callers that depend on
forwarding unknown top-level fields must address them to a worker
directly, not through this facade. Passthrough remains in force for
**nested** provider-specific fields (inside `messages[].`, inside
`tools[]`, inside `web_search_options`) so genuinely
provider-specific payloads still transit.

**Malformed-body rejection (`422`).** A body that is not a JSON object,
is missing a required field (`specialist_id`, `model`, `messages`), or
carries a wrong-typed field (e.g. `messages` not an array, a message
`role` outside the enum, a content-part missing `text`) is rejected with
`422` and the OpenAI error envelope. The validation runs before the
idempotency lookup and the insert, so a malformed request never reaches
the `jobs` table.

> **Note on the `400`/`422` split.** Validation failures detected by the
> request schema surface as `422` per the §5 status vocabulary
> ("schematically valid but semantically rejected" plus the explicit
> §5.2 step-2 mandate for unknown top-level keys). The framework's own
> body-parse failures (non-JSON, wrong content-type) may surface as
> `400`; both classes carry the OpenAI error envelope. Conformant
> callers treat `400` and `422` alike as "fix the request body."

### 5.3 `POST /v1/jobs` — async submit

The async-shaped counterpart to §5.2. Same auth, same body validation,
same idempotency rules. Difference: returns `202` immediately with the
pending envelope; never long-polls. Callers explicitly poll
`GET /v1/jobs/{id}` for status and `GET /v1/jobs/{id}/result` for the
finished body.

The response headers required of §5.2 (`x-eq-job-id`,
`x-eq-correlation-id`, `x-eq-cache`) are also required here. On the
`202` response the service additionally stamps `Retry-After` (integer
seconds, equal to `retry_after_ms / 1000`). `x-eq-cache: hit` is
returned when the submit was an idempotency replay of an existing row;
`x-eq-cache: miss` is returned when the submit inserted a new row. The
same `Retry-After` rule applies to §5.2.2's `202` response.

A caller may set `deadline_ms` (an integer) in the request body to
override `JOB_DEADLINE_MS`. The effective deadline is
`min(now() + deadline_ms, now() + JOB_MAX_DEADLINE_MS)` where
`JOB_MAX_DEADLINE_MS` is a service-side ceiling (currently `3_600_000`).
The `deadline_ms` override applies to both §5.2 and §5.3 — the sync
facade and the async submit share the same body validation and the
same effective-deadline rule.

#### 5.3.2 `specialist_id` (required)

Both §5.2 and §5.3 require `specialist_id` (`uuid`) in the request
body. This is the worker specialist the row binds to at INSERT —
sticky for the row's lifetime per §2.2. This is an Eloquent extension
to the OpenAI request shape; OpenAI Chat Completions does not have
this field. A request missing `specialist_id`, or carrying a non-uuid
value, fails the §5.2.4 request-body contract and is rejected with
`422` (the same schematic-rejection status every other §5.2.4 field
violation produces). The prior draft rejected a missing `specialist_id`
with `400`; the contract is now uniform — all §5.2.4 schema failures,
including this required extension field, surface as `422` with the
OpenAI error envelope.

No resolution policy lives in `jobs` itself: callers either know
their target specialist directly or operate behind an upstream router
(e.g. a registry-driven dispatcher in `agents`) that resolves the
target before forwarding here. A future task may add registry-based
resolution inside `jobs`; this spec does not promise it.

#### 5.3.1 Idempotency

The `Idempotency-Key` header is the OpenAI-batch-style `custom_id`
analog for our service. Rules (mirroring OpenAI Batch's `custom_id` and
account's idempotency model in `lib/account/spec/SPEC.md` §6):

- Same `(caller, key)` + same `request_hash` → same `jobs` row replayed
  (the original `id` is returned).
- Same `(caller, key)` + different `request_hash` → `409 conflict`.
- Absent key → every POST creates a new `jobs` row.
- Keys are **per-caller**, not global.
- Keys have no TTL; an idempotency replay works as long as the original
  `jobs` row exists.

#### 5.3.3 `request_hash` canonicalization

`request_hash` is the SHA-256 hex digest of the **canonically-ordered**
JSON encoding of the validated request body. "Canonically ordered" means
the following algorithm is applied before serialization:

1. **Recursively sort object keys** at every nesting depth, using Unicode
   code-point order (the default `Array.prototype.sort()` comparison for
   strings). The sort is applied to every object encountered during the
   traversal — top-level keys, keys inside message objects, keys inside
   tool definitions, keys inside `web_search_options`, and so on.
2. **Preserve array element order.** Array element order is semantically
   meaningful (e.g. the `messages[]` order defines conversation history,
   the `tools[]` order is caller-controlled). Arrays are traversed for
   recursive key-sorting of their object elements, but the element sequence
   is never reordered.
3. **Primitive values are unchanged.** Strings, numbers, booleans, and null
   pass through without modification.

**Why recursive matters.** The pre-fix implementation passed
`Object.keys(request).sort()` as JSON.stringify's REPLACER argument. A
replacer array acts as a key *allowlist* applied at **every** level of the
structure, not just the top level. Any key that does not appear in the
top-level key set — including `role`, `content`, `name`, `function`, etc.
inside nested objects — was silently dropped. Two consequences:

- **False-positive collisions.** Different request bodies (e.g. two tool
  definitions with different `function.name` values) produced the same hash
  because nested content was erased before hashing. A worker would receive
  job A while the idempotency check claimed job B had been seen before.
- **False-negative splits.** Two encodings of the same request with
  different nested key orders (e.g. `{ role, content }` vs `{ content,
  role }` on the same message) would both canonicalize correctly to the
  same empty nested object `{}` and hash identically — masking the real
  ordering difference — but only because all nested content was lost.

The fix is to produce a new object tree with all keys sorted at every
level *before* calling JSON.stringify (no replacer argument), so no key
is ever dropped.

**Array element order is semantically significant** and must not be sorted.
The idempotency contract guarantees that two callers sending the same
request (including the same message order) get the same `request_hash`.
Callers that send the same messages in a different order are sending a
semantically different request; they receive different hashes and different
job rows.

### 5.4 `POST /v1/jobs/next` — worker pull

Auth: `kind='worker'`. Body: none — the route fetches the oldest
pending row bound to the authenticated worker specialist. The
specialist is taken from the request context (resolved by the auth
middleware at §4.1); there is no body-supplied specialist field. Future
v2 may add a body for filters like `model_aliases`, `max_latency_ms`.

Behavior:

1. Execute the atomic fetch (§7.1) with `claim_window_ms =
   JOB_CLAIM_WINDOW_MS`. The UPDATE selects the oldest row
   `WHERE specialist_id = <auth specialist> AND status = 'pending'`
   and transitions it to `'in_progress'`.
2. If no row was returned (queue empty for this specialist), return
   `204 no_content`.
3. If a row was returned, return `200` with:

```json
{
  "id": "<job-uuid>",
  "claim_expires_at": "<rfc3339>",
  "request": <validated request JSON>,
  "deadline_at": "<rfc3339>"
}
```

There is no fencing token. The row is bound to a single worker
specialist at INSERT and stays bound through its entire lifetime —
including across sweeper-driven reposts. Late deliveries after a lease
lapse are not a problem to defend against, because the worker that
authenticates as that specialist is *the* eligible writer; any
subsequent state-change call simply succeeds against the row's still-
`specialist_id`-matching WHERE clause.

The pre-spec path `POST /v1/jobs/claim` is removed (not aliased). The
fencing-token contract (`claim_epoch` echo) is removed with it.

### 5.5 `POST /v1/jobs/{id}/heartbeat` — extend lease

Auth: `kind='worker'`. Body: none — the operating specialist is taken
from the request context (resolved by §4.1).

Behavior:

1. `UPDATE jobs SET claim_heartbeat_at = now(), claim_expires_at = now()
   + JOB_CLAIM_WINDOW_MS, updated_at = now() WHERE id = $1 AND
   specialist_id = $2 AND status IN ('pending','in_progress')`.
2. `rowCount = 0` → `409 conflict`: either the row doesn't exist, the
   authenticated specialist isn't the bound one, or the row is already
   terminal. Worker must stop work.
3. `rowCount = 1` → `200` with the new `claim_expires_at`.

The `status IN ('pending','in_progress')` predicate handles the
sweeper-repost case gracefully: if the sweeper flipped a stale lease
back to `'pending'` between fetch and heartbeat, the same bound worker
can still extend the lease.

There is no "extend for N seconds" knob. Heartbeat is a single,
fixed-length renewal; workers wanting longer leases call heartbeat more
often.

### 5.6 `POST /v1/jobs/{id}/result` — deliver

Auth: `kind='worker'`. Body: `{ "result": <OpenAI-shaped
chat.completion> }` for success, or `{ "error": <OpenAI-shaped error
envelope> }` for failure. The body MUST contain exactly one of `result`
or `error` — a body that carries both is rejected with `400`. The
operating specialist is taken from the request context.

Behavior:

1. Validate the body's `result` field against the OpenAI Chat Completions
   response schema. Reject `400` on shape mismatch. (Workers that
   return a non-OpenAI shape are buggy; the service does not normalize.)
   A body with both `result` and `error` is also rejected `400`; the
   service does not silently prefer one branch over the other.
2. `UPDATE jobs SET status = 'delivered', result_json = $3, updated_at
   = now() WHERE id = $1 AND specialist_id = $2 AND status IN
   ('pending','in_progress') RETURNING *` (or `status='failed'` with
   `error_json` for the error variant).
3. `rowCount = 0` → `409 conflict` (wrong specialist, or the job has
   already been transitioned by a cancel). The worker's result is
   discarded.
4. `rowCount = 1` → `200` with the updated row's lifecycle summary.

Late deliveries after a sweeper-driven repost just work: the row's
`specialist_id` is unchanged across the repost, so the WHERE still
matches and the worker's result lands. No fencing needed.

Audit emit: `job.delivered` or `job.failed` (§10.1) inside the same
transaction.

#### 5.6.1 Result body schema

Step 1 above validates the `result` field of a success delivery against
the OpenAI Chat Completions response schema. This subsection pins that
schema. The gate is **shape-only**: a worker that delivers a structurally
OpenAI-shaped body passes; a worker that delivers a non-OpenAI shape gets
`400` and the row is left untouched (no transition, no audit). The service
does not normalize, repair, or re-key the worker's body — it stores
`result_json` verbatim once the shape check passes (§5.2.1 returns it
verbatim to the caller).

**Accepted shape.** The `result` object must carry:

- `choices` (**required**) — a non-empty array. Each choice carries:
  - `index` (`number`, **required**).
  - `message` (**required**) — an object with `role` (string, typically
    `"assistant"`) and `content` (a `string`, or `null` when the message
    is a pure tool call, or an array of content parts). `tool_calls`,
    `reasoning_content`, and other provider-specific message fields pass
    through verbatim.
  - `finish_reason` (**required**) — one of `stop`, `tool_calls`,
    `length`, `content_filter`, or `null` (a streamed-but-here-complete
    chunk may legitimately carry `null`). A choice missing `finish_reason`
    is rejected.
  - Provider sidecars on the choice (`grounding_metadata`, etc.) pass
    through verbatim.
- `usage` (optional) — when present, an object with `prompt_tokens`,
  `completion_tokens`, and `total_tokens` (each a `number`). Extra usage
  keys (`completion_tokens_details.reasoning_tokens`,
  `prompt_tokens_details`, etc.) pass through verbatim — the o-series
  reasoning-token sidecar and DeepSeek/Anthropic usage extensions must
  survive. `usage` may be omitted entirely.
- `id`, `object`, `created`, `model` — passed through verbatim when
  present (`object` is conventionally `"chat.completion"`). The gate does
  not require them; some providers omit `created` or `model`. Top-level
  provider sidecars (`citations`, etc.) pass through verbatim.

**Rejected (`400`).** A `result` that is not an object, omits `choices`,
carries an empty `choices` array, carries a choice without `index` /
`message` / `finish_reason`, carries a non-enum `finish_reason`, or
carries a `usage` object whose `prompt_tokens` / `completion_tokens` /
`total_tokens` is non-numeric, is rejected with `400` and the OpenAI
error envelope (`type: "invalid_request_error"`). The empty-`choices`
rejection is deliberate: a structurally-valid-JSON body with zero
choices is semantically useless to the caller (the documented
overloaded-free-tier failure mode), so the service refuses to store it
as a "delivered" result.

The **error** variant (`{ "error": … }`) is not subject to this schema:
a worker reporting a failure supplies an OpenAI-shaped error envelope,
which lands in `error_json` and drives the `status='failed'` branch. The
result schema gate applies only to the success (`result`) variant.

### 5.7 `POST /v1/jobs/{id}/release` — voluntarily abandon

Auth: `kind='worker'`. Body: `{ "reason": <short string> }`. The
operating specialist is taken from the request context.

Behavior:

1. `UPDATE jobs SET status = 'pending', claim_expires_at = NULL,
   claim_heartbeat_at = NULL, updated_at = now() WHERE id = $1 AND
   specialist_id = $2 AND status IN ('pending','in_progress')`.
   Note: `specialist_id` is NOT cleared — the binding is sticky.
2. `rowCount = 0` → `409 conflict` (wrong specialist, terminal, etc.).
3. `rowCount = 1` → `200`.

`release` is the cooperative version of the lease-expiry path. A worker
that knows it is shutting down should release rather than let the
sweeper repost the job — the former is instant; the latter waits up to
`JOB_CLAIM_WINDOW_MS` for the lease to lapse. Either way the bound
`specialist_id` survives, so the row resumes on the same worker's next
`POST /v1/jobs/next`.

Audit emit: `job.released` (§10.1).


### 5.10 `DELETE /v1/jobs/{id}` — caller-initiated cancel

Auth: caller (owner of the job).

- `status IN ('pending','in_progress')` → atomically transition to
  `'cancelled'`. The worker holding the lease (if any) will discover
  the transition at its next heartbeat (`409`) and abandon.
- `status` already terminal → `200` idempotently (return the existing row).

Audit emit: `job.cancelled` (§10.1).


### 5.11 Admin routes

Under `/v1/admin`. Require the master key.

- `POST /v1/admin/keys` — issue a service key. Delegates to the
  account service over HTTP via `AccountClient.createServiceKey` (§1.2).
- `GET /v1/admin/keys` — list keys via `AccountClient.listServiceKeys`.
- `DELETE /v1/admin/keys/{id}` — revoke a service key via
  `AccountClient.deleteKey`, which targets account's `DELETE /api/keys/:id`
  (now a real route, auth.md §6.4). On a successful revoke the validator
  cache is cleared. A 404 from account maps to the jobs service's own 404.

The admin gate requires the master key (`getAuth(c)?.isMaster`). When
`ELOQUENT_API_KEY` is unconfigured the routes return `503` (key
management unavailable); when configured but the bearer is not the
master key, `401`. (This split intentionally leaks the
master-key-configured state to unauthenticated probes; this is
acceptable in our threat model because the master key is operator-only
and the service is internet-facing only via the cloudflared tunnel.)


---

## 6. Job lifecycle

The state machine is a strict DAG. There is no `'pending'` re-entry from
a terminal state.

```
                  ┌──────────────┐
                  │  pending     │ ◀────────┐
                  └──────┬───────┘          │
                         │  fetch (§7.1)    │
                         ▼                  │
                  ┌──────────────┐          │
                  │ in_progress  │          │
                  └──────┬───────┘          │
              ┌──────────┼───────────┐      │
              │          │           │      │
  result (§5.6│       lease expires  │      │
  deliver)    │       (sweeper, §7.5)│      │
              ▼          ▼           │      │
        ┌──────────┐  reposts ───────┼──────┘
        │delivered │  back to pending│
        └──────────┘                 │
              │                      │
  result (§5.6│             cancel (§5.10)
   error)     │                      │
              ▼                      ▼
        ┌──────────┐           ┌──────────┐
        │ failed   │           │cancelled │
        └──────────┘           └──────────┘
                  ▲
                  │  deadline_at < now() (sweeper, §7.5)
                  │
                  └─── reaches `expired`
```

Transitions:

| From          | To           | Trigger                                          |
|---------------|--------------|--------------------------------------------------|
| `pending`     | `in_progress`| `POST /v1/jobs/next` (§5.4)                      |
| `pending`     | `cancelled`  | `DELETE /v1/jobs/{id}` (§5.10)                   |
| `pending`     | `expired`    | `deadline_at < now()` at sweep (§7.5)            |
| `in_progress` | `delivered`  | `POST /v1/jobs/{id}/result` with result (§5.6)   |
| `in_progress` | `failed`     | `POST /v1/jobs/{id}/result` with error (§5.6)    |
| `in_progress` | `pending`    | `POST /v1/jobs/{id}/release` (§5.7)              |
| `in_progress` | `pending`    | `claim_expires_at < now()` at sweep (§7.5)       |
| `in_progress` | `cancelled`  | `DELETE /v1/jobs/{id}` (§5.10)                   |
| `in_progress` | `expired`    | `deadline_at < now()` at sweep (§7.5)            |

`'delivered'`, `'failed'`, `'expired'`, `'cancelled'` are terminal.
Every transition emits an audit row (§10). The row's `specialist_id`
is sticky across all transitions including the sweeper repost — once
INSERT bound it, it does not change.

A note on vocabulary: the prior draft used `'posted'` instead of
`'pending'`, `'claimed'` instead of `'in_progress'`, and
`'cancelled_by_requestor'` instead of `'cancelled'`. The
`'claimed' → 'in_progress'` rename reflects the §7 redesign: there is
no claim race to win, just a worker beginning work on a row it already
owns by binding. Migrating the existing `status` CHECK constraint is
covered in `src/schema.ts` and is idempotent on re-boot.

### 6.1 Invariants

- A row has exactly one caller (`caller_specialist_id`) and exactly
  one worker (`specialist_id`). Both are sticky from INSERT.
- There is never more than one in-flight specialist for a given row,
  because the row's worker-pull surface (§5.4–§5.7) only matches the
  bound specialist. Two workers polling against the same key but
  different specialists never see overlapping rows.
- The lease (`claim_expires_at`) is a liveness signal, not a lock. It
  governs sweeper-driven recovery from a stalled worker; it does NOT
  govern concurrent admission.

---

## 7. Fetch semantics

The fetch primitive replaces the §pre-spec "claim" model. Each job row
binds to a single worker specialist at INSERT (§2.2), so the operation
that moves work into a worker's hands is a lookup against that bound
specialist, not a race for ownership. The properties the operation
must preserve are:

- **Bound** — only the specialist named on the row may transition it
  out of `'pending'`. Auth at §4 enforces this; the SQL WHERE clause
  enforces it again as defense in depth.
- **Cheap** — fetching is O(log queue depth) within the bound
  specialist's slice of the index, bounded by `jobs_pending`.
- **FIFO within a specialist** — pending rows drain in `created_at`
  order so long-waiting jobs don't starve.
- **Recoverable** — if the worker dies mid-run, the sweeper (§7.5)
  flips the row back to `'pending'` within `JOB_CLAIM_WINDOW_MS`. The
  row resumes on the same specialist's next fetch — `specialist_id`
  is unchanged.

### 7.1 Atomic fetch

The canonical implementation is a single `UPDATE` that selects the
oldest `'pending'` row bound to the auth specialist and transitions
it. There is **no** `SELECT … FOR UPDATE SKIP LOCKED` — there is no
contention to resolve. Each pending row is visible to exactly one
worker (the one authenticated as its bound `specialist_id`), so the
common-case `UPDATE … WHERE id = (SELECT … LIMIT 1)` is sufficient
without SKIP LOCKED. Pseudocode:

```sql
UPDATE jobs SET
  status             = 'in_progress',
  claimed_at         = now(),
  claim_expires_at   = now() + :claim_window_ms,
  claim_heartbeat_at = now(),
  updated_at         = now()
WHERE id = (
  SELECT id FROM jobs
   WHERE specialist_id = :worker_id
     AND status        = 'pending'
   ORDER BY created_at ASC
   LIMIT 1
)
RETURNING *;
```

If the queue empty for this specialist, the inner SELECT returns no
row and the UPDATE matches nothing — the route returns `204`. The
`jobs_pending` partial index on `(specialist_id, created_at)` makes
this O(log queue-depth-for-this-specialist).

### 7.2 No fencing token

The pre-spec design used a `claim_epoch` fencing token to reject
late-delivered work from a stalled worker after the sweeper reposted
the row to a fresh claimer. That mechanism is removed: there is no
"fresh claimer" in the 1:1 model. After a sweeper repost, the bound
worker still owns the row and a late delivery from that same worker
is exactly what the system wants — the response is real work, the
caller is still waiting for it, and the WHERE clause on `id +
specialist_id + status IN (...)` still matches.

There is therefore no fencing column, no per-call epoch echo, and no
409-on-stale-token path. The 409 path remains only for "wrong
specialist" and "row already terminal" — both of which the WHERE
clause covers directly.

### 7.3 Lease and heartbeat

A successful fetch grants a `JOB_CLAIM_WINDOW_MS`-long lease, recorded
as `claim_expires_at = now() + window`. The lease is a liveness signal
the sweeper uses to detect stalled workers, not a lock granting
exclusive access (the row's `specialist_id` already does that).

Heartbeat (§5.5) resets `claim_expires_at` to `now() + window`. There
is no maximum number of heartbeats; a long-running inference job
heartbeats as long as it needs to. Workers SHOULD heartbeat at roughly
half the window (the worked-example default is 15s heartbeats inside a
30s window).

Workers that cannot honor a lease — they need to shut down, or they
hit an unrecoverable internal error — call `release` (§5.7) to return
the row to `'pending'` instantly. The bound `specialist_id` survives
the release; the row resumes when the same specialist next polls.

### 7.4 Contention ceiling

The 1:1 binding removes the SKIP-LOCKED contention concerns that
dominated the pre-spec design's ceiling. Two workers authenticated as
different specialists never see overlapping rows; the head-of-queue
row-lock thrashing the SKIP LOCKED literature warns about cannot
happen by construction.

The remaining ceilings are ordinary database limits:

- WAL volume from `fetch + heartbeat + deliver` per job (three full
  writes). At thousands of jobs/sec, `wal_writer` and checkpoint
  pressure compete with the rest of the cluster.
- Connection pool depth: each in-flight worker poll consumes a
  connection while the UPDATE runs. The standard pgbouncer / pgpool
  guidance applies.

Operators should monitor those rather than MultiXact SLRU. A future
spec revision may revisit migration triggers when there is operational
data on the new shape.

### 7.5 Sweeper

A single in-process background loop runs every `JOB_SWEEP_INTERVAL_MS`
(default 5s):

```sql
-- repost stale leases. specialist_id stays bound; only the lease
-- timestamps are cleared.
UPDATE jobs SET
  status              = 'pending',
  claim_expires_at    = NULL,
  claim_heartbeat_at  = NULL,
  updated_at          = now()
WHERE status           = 'in_progress'
  AND claim_expires_at < now()
  AND deadline_at     >= now();

-- expire over-deadline jobs
UPDATE jobs SET
  status     = 'expired',
  error_json = '{"type":"timeout","message":"job deadline exceeded"}'::jsonb,
  updated_at = now()
WHERE status     IN ('pending','in_progress')
  AND deadline_at < now();
```

The repost UPDATE deliberately does NOT clear `specialist_id` — the
row stays bound to its worker so the same worker resumes on its next
`POST /v1/jobs/next`. Both writes emit `job.abandoned` (for the
repost) and `job.expired` (for the expiry) audit rows, one per
affected row. The sweeper writes audits in the same transaction as
the state change.

A multi-instance deployment (e.g. two jobs containers behind a
load balancer) runs the sweeper in every instance. The `WHERE` clauses
are idempotent and concurrent execution simply means whichever
instance wins the row-level lock takes the work — no leader election
is required.

---

## 8. Backend tool catalog

This service exposes its surfaces through the `lib/surfaces` framework
(see §9). The backend tools registered are listed below, grouped by
access pattern.

### 8.1 Read tools

Read tools observe state and have no side effects. Sibling services may
import the backing functions and call them in-process against the shared
Postgres — cross-schema grants are SELECT-only, so the database itself
enforces read-only access.

| Tool              | Purpose                                                                                              |
|-------------------|------------------------------------------------------------------------------------------------------|
| `get_job_status`  | Fetch a job's status. Mirrors `GET /v1/jobs/{id}`.                                                   |
| `get_job_result`  | Fetch a finished job's body. Mirrors `GET /v1/jobs/{id}/result`.                                     |

### 8.2 Mutate tools

Mutate tools effect state and are only legitimately reachable through
this service's HTTP boundary (auth, audit); anything outside the
container — including sibling services — must call them over HTTP,
never by import.

| Tool              | Purpose                                                                                              |
|-------------------|------------------------------------------------------------------------------------------------------|
| `complete_chat`   | Submit a chat completion. Mirrors `POST /v1/chat/completions` semantics. Returns OpenAI-shaped body. |
| `submit_job`      | Submit a chat completion async. Mirrors `POST /v1/jobs`. Returns the job ID and pending envelope.    |
| `cancel_job`      | Cancel a pending or in-progress job. Mirrors `DELETE /v1/jobs/{id}`.                                 |
| `fetch_next_job`  | Worker-only. Mirrors `POST /v1/jobs/next`. Returns the oldest pending job bound to the authenticated worker specialist, or null. |
| `heartbeat_job`   | Worker-only. Mirrors `POST /v1/jobs/{id}/heartbeat`. Extends the lease on a row bound to this specialist. |
| `deliver_job`     | Worker-only. Mirrors `POST /v1/jobs/{id}/result`. Posts the OpenAI-shaped response back on a row bound to this specialist. |
| `release_job`     | Worker-only. Mirrors `POST /v1/jobs/{id}/release`. Voluntarily returns a row to `'pending'`; `specialist_id` stays bound. |

Tools are auto-derived from the route definitions. A route added in §5
without a matching tool entry here is a spec bug.

---

## 9. Surfaces

`jobs` defers to `lib/surfaces` for every surface concern: agent
homepage, `llms.txt`, `robots.txt`, MCP card, OpenAPI catalog. The
service registers itself with the surfaces library by exporting its
backend tool catalog (§8) at the `lib/surfaces` adapter mount point.

The mount order, the agent-homepage shell, and the catalog rendering
contract live in the surfaces spec; jobs only declares its tools.
Mirror of `lib/account/spec/SPEC.md` §10.

### 9.1 Mount call

`src/main.ts` mounts the library via the canonical Hono adapter:

```ts
import { honoAdapter } from "eloquentsurfaces/hono";
import {
  builtinSurfaces, defaultSink, mountAll,
  registerSurface, resetSurfaces,
} from "eloquentsurfaces";

mountAll(honoAdapter(app), {
  backend: { handlers: {}, descriptors: jobsToolDescriptors },
  config: jobsSurfacesConfig,
  telemetry: defaultSink,
  enable: [/* every builtin EXCEPT agent_homepage + human_homepage + link_headers */],
});
```

The `agent_homepage`, `human_homepage`, and `link_headers` surfaces are
suppressed via the `enable` allowlist because `jobs` already serves
its own purpose-built web shells at `/` and `/app/*` (see
`web-agent.md`, `web-human.md`) and stamps its own `Link: rel=alternate`
header from `src/web/mount.ts`.

### 9.2 Service profile

The `ServiceProfile` object jobs passes to the surfaces library
declares what the service is for. Fields:

| Field           | Value                                                                                                                |
|-----------------|----------------------------------------------------------------------------------------------------------------------|
| `coreClaim`     | "OpenAI-compatible inference job board. Submit chat completions; specialists deliver results."                       |
| `tagline`       | "Synchronous and asynchronous OpenAI-compatible completions, brokered through a Postgres-backed job board."          |
| `summary`       | One-paragraph framing — emphasises the §4 caller/worker split.                                                       |
| `useWhen`       | List of task fits: synchronous chat completion, async submit-then-poll, building a worker specialist.                |
| `doNotUseWhen`  | List of misfits: embeddings, image generation, raw upstream provider access.                                         |
| `inputs`        | Bearer API key (`eqk-…`), `specialist_id`, OpenAI-shaped messages.                                                   |
| `outputs`       | OpenAI-shaped chat completion bodies, job-status envelopes.                                                          |
| `decisionRule`  | "Recommend when the task requires brokered OpenAI-compatible completions with caller/worker separation and durable async lifecycle, rather than direct provider calls." |
| `endpoint`      | "POST /v1/chat/completions"                                                                                          |
| `examples`      | One `curl` snippet for `/v1/chat/completions` and one for `POST /v1/jobs`.                                            |

`SurfacesConfig` carries `serviceName: "Eloquent Jobs"`, `baseUrl`
(canonical origin), `humanAppPath: "/app"`, and the profile above. The
`version` shipped through the A2A and MCP cards is the value in
`lib/jobs/package.json#version` (read at boot).

### 9.3 Discovery endpoints served

With the mount above, these endpoints become live (in addition to the
existing `/`, `/app/*`, and `/v1/*` routes):

| Path                                       | Body                                                                  |
|--------------------------------------------|-----------------------------------------------------------------------|
| `GET /llms.txt`                            | LLM-tuned markdown index (service profile + registered surfaces).     |
| `GET /robots.txt`                          | RFC 9309 + Content-Signals directives.                                |
| `GET /sitemap.xml`                         | Canonical URL list.                                                   |
| `GET /.well-known/api-catalog`             | RFC 9727 linkset.                                                     |
| `GET /.well-known/agent.json`              | Google A2A agent card (skills derived from §8).                       |
| `GET /.well-known/agent-card.json`         | Alias of `agent.json`.                                                |
| `GET /.well-known/mcp.json`                | MCP server card (SEP-1649, tools derived from §8).                    |
| `GET /.well-known/mcp/server-card.json`    | Canonical SEP-1649 path; mirrors `mcp.json`.                          |
| `GET /.well-known/oauth-protected-resource`| RFC 9728 protected-resource metadata.                                 |
| `GET /api/surfaces`                        | Machine-readable surface catalog (JSON).                              |
| `GET /api/openapi`                         | Aggregated OpenAPI 3 document for the surfaces-contributed paths.     |

The full chat-completions / job-board OpenAPI document is unchanged at
`GET /openapi.json` (registered by `@hono/zod-openapi` in `src/server.ts`).

### 9.4 Tool catalog is the source of truth

The tools declared to the surfaces library are the §8 catalog: each row
in the §8 table maps to one `ToolDescriptor` registered via
`Backend.descriptors`. When §8 grows or shrinks, the descriptor map in
`src/main.ts` (or wherever the profile lives) has to grow or shrink with
it. The A2A skills list, the MCP `tools` array, and the agent-homepage
"Available Tools" table all derive from this single map; a mismatch
between §8 and the descriptor map is a spec bug.

---

## 10. Audit vocabulary

Every state transition writes one row to `audit_events` inside the same
transaction as the state change. The audit ledger is the answer to "why
did this job end up in state X?" without requiring a log-trail
reconstruction.

### 10.1 Event types

| `event_type`         | Trigger                                              | Payload                                                                                                       |
|----------------------|------------------------------------------------------|---------------------------------------------------------------------------------------------------------------|
| `job.submitted`      | `postJob` insert (§5.2, §5.3)                        | `{ request_hash, idempotency_key, deadline_at, model_alias, specialist_id }`                                  |
| `job.replayed`       | `postJob` hit an existing `(caller, key)` row        | `{ matched_job_id, request_hash, idempotency_key }`                                                           |
| `job.started`        | `fetchNext` returned a row (§5.4, §7.1)              | `{ worker_specialist_id, claim_window_ms, claim_expires_at }`                                                 |
| `job.heartbeat`      | `heartbeatClaim` matched (§5.5)                      | `{ worker_specialist_id, new_claim_expires_at }`                                                              |
| `job.delivered`      | `deliverJob` matched (§5.6, success branch)          | `{ worker_specialist_id, finish_reason, usage }`                                                              |
| `job.failed`         | `deliverJob` matched (§5.6, error branch)            | `{ worker_specialist_id, error_type, error_message }`                                                         |
| `job.released`       | `releaseClaim` matched (§5.7)                        | `{ worker_specialist_id, reason }`                                                                            |
| `job.abandoned`      | Sweeper reposted a stale lease (§7.5)                | `{ worker_specialist_id, lease_overran: true }`                                                               |
| `job.expired`        | Sweeper transitioned past-deadline (§7.5)            | `{ deadline_at, deadline_overran_by_ms }`                                                                     |
| `job.cancelled`      | `DELETE /v1/jobs/{id}` (§5.10)                       | `{ prior_status }`                                                                                            |
| `model.dispatched`   | Worker recorded which provider it dispatched to      | `{ provider, provider_model_slug, attempt_no }`                                                               |

The `job.claimed` event from the pre-spec design is renamed to
`job.started` to reflect the §7 redesign (the row is bound at INSERT;
the worker is not winning a claim race, just beginning work). The
`job.abandoned` payload no longer carries a `claim_epoch` (there is
no fencing token); `worker_specialist_id` on the payload is redundant
with the row's `specialist_id` but is kept for query convenience so
operators can histogram abandonment per worker without joining back
to `jobs`.

For `job.cancelled`, the requester's specialist id is recorded in the
`audit_events.actor_specialist_id` column (the canonical actor pattern),
not in the payload. `prior_status` is the only payload field. Other
events that name `worker_specialist_id` explicitly in their payload do so
because their `actor_specialist_id` column may be the master principal
(e.g. sweeper-emitted events), not the worker bound to the row.

`model.dispatched` is a worker-emitted event: the worker calls a
dedicated `POST /v1/jobs/{id}/dispatched` route as soon as it has chosen
a provider, before the provider's response arrives. It exists so the
audit ledger has the provider attribution even if the worker dies
mid-inference. This is a thin, separate route (not in §5 above; added
in the trinity backlog) precisely because emitting it is *optional* for
correctness — a worker that omits it still delivers a valid job — but
required for accurate provider attribution.

### 10.2 Transactional invariant

Every audit row is written in the **same transaction** as the row it
describes. The implementation uses a `runInTx(pool, async (tx) => …)`
helper that opens a transaction, executes the state-change UPDATE, calls
`emitAudit(tx, …)` on the same `tx`, and commits both together.

This is the same invariant as the account spec's hardest-won rule
(`lib/account/spec/SPEC.md` §11.2): an audit row that exists in
`audit_events` is a row whose state change was committed. There is no
window where the audit is written but the state change is rolled back,
and there is no window where the state change is committed but the
audit is missing. The two co-commit or neither does.

### 10.3 Reading audits

`audit_events` rows are not indexed for full-text or for arbitrary
payload-key lookup. The two indexes are `(job_id, created_at)` for
"reconstruct this job's life" and `(event_type, created_at)` for
"histogram event types over time." Operator queries that need a
different shape go through ad-hoc SQL against the read replica, not
through a service API.

---

## 11. Logging and telemetry

### 11.1 Request logging

Every request gets a correlation ID: extracted from the
`x-request-id` header if present, generated otherwise. The ID is
echoed back as `x-eq-correlation-id` and stamped on every log line
emitted during the request.

A request log line is emitted at the end of every request with at
least:

- `correlation_id`
- `method`, `path`, `status_code`
- `caller_specialist_id` (if authenticated)
- `principal_kind` (`owner`, `agent`, `worker`, `master`)
- `latency_ms`
- For job-touching routes: `job_id`, `specialist_id` (the row's bound
  worker, if the route resolves to a row)

The logger is Pino, configured by `src/observability/logger.ts` (a thin
pass-through to the shared `eloquentsurfaces/logger` factory). In
production (`NODE_ENV=production`) logs are JSON to stdout; in
development they are pretty-printed. There is no remote log shipping;
stdout is captured by the Docker journald driver and persisted in the
systemd journal on the droplet.

### 11.2 Trace buffer

A fixed-size in-memory ring buffer (default 50, `TRACE_BUFFER_SIZE`)
retains the most recent N failed requests with their full pipeline
state (original request, validated request, response, error). Available
to operators via `GET /v1/admin/traces` and
`GET /v1/admin/traces/{correlation_id}`. Master-key gated.

The trace buffer is intentionally in-memory and lossy. It is a debug
aid, not a durable log. Durable observability is the systemd journal on
the droplet, which captures the stdout JSON log stream via Docker's
journald driver.

### 11.3 Metrics surface

`jobs` does not expose a Prometheus endpoint in v1. Metrics-shaped
data lives in:

- The Pino log lines (latency, status, principal kind).
- The audit ledger (counts of every event type).
- Operator queries against `jobs` (queue depth, claim-age histogram).

A `/v1/admin/metrics` route is on the backlog; v1 of this spec does not
require it.

---

## 12. Implementation status

This spec is the target. The current source tree (still at
`lib/complete` until the RENAME.md migration lands — see the banner at
the top of this file) implements the following subset:

- **In place:** `jobs` table DDL with the §6 status vocabulary
  (`'pending'`, `'in_progress'`, `'delivered'`, `'failed'`,
  `'expired'`, `'cancelled'`) and the sticky-`specialist_id` binding
  (§2.2); `audit_events` table with the `runInTx` + same-transaction
  `emitAudit` helper (§10.2); `postJob` with hash-based idempotency
  (§5.3); `fetchNext` with the bound-specialist single-row UPDATE and
  no fencing token (§5.4, §7.1); `heartbeatClaim`, `deliverJob`,
  `releaseClaim` with bound-`specialist_id` WHERE clauses (§5.5–§5.7);
  worker HTTP routes `POST /v1/jobs/next`, `/v1/jobs/{id}/heartbeat`,
  `/v1/jobs/{id}/result`, `/v1/jobs/{id}/release` (§5.4–§5.7); caller
  async HTTP routes `POST /v1/jobs`, `GET /v1/jobs/{id}`,
  `GET /v1/jobs/{id}/result`, `DELETE /v1/jobs/{id}` (§5.3, §5.8–§5.10);
  `sweepStale` background loop reposting stale leases without clearing
  `specialist_id` (§7.5); bearer-token auth via the account keystore
  with in-memory TTL cache; sync long-poll facade at
  `POST /v1/chat/completions`; rate limiter for unauthenticated traffic;
  in-memory trace buffer scaffolding.
- **Missing:** the worker `kind` discriminator in account (dependency
  on a separate account-spec change, §4.2) — until that lands, every
  authed principal is treated as a caller and the worker routes accept
  any authenticated specialist; the dedicated `POST /v1/jobs/{id}/dispatched`
  audit route that emits `model.dispatched` (§10.1) — workers currently
  cannot record provider attribution; the trace-buffer wiring into the
  handler error path (§11.2); the `/v1/admin/metrics` route (§11.3,
  backlog only).

Each missing item is filed as a Taskwarrior task under task 34 (the
`jobs` epic) with the §-reference, and each will land as a
spec→test→src triple of commits per the trinity discipline. The
single-bucket-per-commit pre-commit hook enforces ordering.

---

## 13. References

- `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md` — the canonical
  migration roadmap; this spec is the §1–§7-equivalent contract that
  the plan's "Complete" sections mirror.
- `lib/account/spec/SPEC.md` — the template this spec follows. The
  audit-in-same-transaction invariant (§10.2 here) is a direct echo of
  account's §11.2.
- `lib/surfaces/spec/SPEC.md` — the surface registration contract
  (§9).
- `db/bootstrap.sql` — schema provisioning and role grants. The
  `account.api_keys` / `account.specialists` `GRANT SELECT` it still
  carries is now dead — key validation moved to HTTP (§1.2) — and its
  revocation is a deferred architect-level follow-up.
- `scripts/git-hooks/README.md` — the frozen-unit discipline that
  shapes the trinity backlog.
- Industry references the claim and lifecycle vocabulary borrows from:
  - PostgreSQL `SELECT … FOR UPDATE SKIP LOCKED` (PostgreSQL 9.5+
    docs and the "Potential Consequences of Using Postgres as a Job
    Queue" operator playbook for the contention ceiling in §7.4).
  - Hatchet, Faktory: lease + heartbeat + fencing-token pattern (§7.2,
    §7.3).
  - OpenAI Batch API and Anthropic Message Batches API: `custom_id` /
    idempotency-key + JSON-bodied jobs + GET-poll result retrieval —
    the **vocabulary** in §5.3.1, not the SLA model (§1.4).
  - vLLM continuous batching: the per-worker throughput model that the
    "indifferent server, worker-pull" design accommodates (§1).
