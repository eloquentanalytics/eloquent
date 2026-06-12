# Sample Library Specification

> **Status: initial spec.** No implementation exists yet. This document
> leads; the first `test/` and `src/` commits for this service will be
> written against it per the trinity discipline (spec → test → src).

Language-neutral specification for the `sample` service in the Eloquent
monorepo. This document describes what the service *is* and *does* — not
how a particular language expresses it. An implementation in any language
that satisfies this spec is conformant.

> **Naming note (jobs rename in flight).** This spec is written against
> the service name **jobs** — the platform's inference job board. At the
> time of writing the live job board is `lib/complete` (spec
> `lib/complete/spec/SPEC.md`); a rename spec (`spec/jobs/initial-rename-spec`)
> is in flight. Every reference to "jobs", the `jobs` Postgres schema, or
> `jobs.eloquentanalytics.com` below reads as "complete", the `complete`
> schema, and `complete.eloquentanalytics.com` until the rename lands.
> Cross-references of the form "jobs §N" resolve against
> `lib/complete/spec/SPEC.md` §N today.

---

## 1. Purpose

The `sample` service is the platform's instrument for inspecting the
**raw sample space** of model responses before any synthesis collapses
it.

Conceptually: a single completion request is one draw from a
distribution. Production consumers usually want the distribution
collapsed to one answer; researchers, evaluators, and orchestrators want
to *see the draws*. `sample` makes N draws first-class: a caller submits
one prompt request plus a list of response **sources** (named worker
specialists and/or anonymous pool draws), and `sample` fans out one job
per source to the jobs service, waits for the children to reach terminal
state, and returns every candidate response — raw, unranked, unmerged —
in source order.

`sample` is deliberately thin. It owns the fan-out, the positional
bookkeeping, the partial-result semantics, and the convenience wire
format. It does **not** judge, rank, dedupe, or synthesize candidates.

### 1.1 Scope

`sample` owns:

- The sample-creation surface (`POST /v1/samples`) and its sync wait
  facade.
- The sample read surface (`GET /v1/samples/{id}`,
  `GET /v1/samples/{id}/results`).
- The cancel surface (`DELETE /v1/samples/{id}`).
- The `sample` Postgres schema (samples, audit).
- Expansion of `pool:<n>` sources into concrete worker specialists.
- The `<ELOQUENT_BREAK>`-delimited convenience format and its
  positional-correspondence guarantee (§7.4).

`sample` does **not** own:

- Job execution, the worker-pull surface, leases, or the job state
  machine. Those are the jobs service (jobs §5–§7). `sample` is a jobs
  *caller*: every state-effecting touch of a job goes through jobs'
  HTTP surface.
- Identity, API-key issuance, or billing. Those live in `account`
  (`lib/account/spec/SPEC.md`). Child jobs bill to the original caller
  (§7.2).
- Pool enrollment, quality scoring, or the participant directory. Those
  live in `pools` (`lib/pools/spec/SPEC.md`); `sample` consumes the
  directory read-only when expanding `pool:<n>` sources (§7.1).
- Synthesis. Collapsing candidates into one answer is the future
  `complete` orchestrator's job (§1.2).

### 1.2 Relationship to complete (the orchestrator)

The platform's target shape splits "many draws" from "one answer". The
future `complete` orchestrator takes a prompt, sources candidates, and
**synthesizes** them into a single response — ranking, merging, voting,
or judging as its policy dictates; its output is one collapsed answer
with the sample space hidden. `sample` is the other half of that split:
it returns the candidates **raw**, exactly as the workers delivered
them, with positional metadata and nothing else. An orchestrator that
wants to synthesize is expected to be a `sample` caller (or to share its
fan-out machinery); an evaluator that wants to study variance,
disagreement, or per-source quality calls `sample` directly and never
sees a synthetic answer. One service collapses the distribution; this
one exposes it.

### 1.3 Site shape

Like every service in the monorepo, `sample` is a **site**: an
importable library plus a containerized HTTP service. The split follows
the platform paradigm:

- **Read tools** (§8.1) observe state and have no side effects. Sibling
  services may import them from the package's `./read-tools` subpath and
  execute them in-process against the shared Postgres — cross-schema
  grants are SELECT-only, so the database itself enforces read-only
  access.
- **Mutate tools** (§8.2) effect state and are only legitimately
  reachable through this service's HTTP boundary (auth, audit). Anything
  outside the container — including sibling services — must call them
  over HTTP, never by import. They are discoverable by agents via the
  `lib/surfaces` catalog (§9).

### 1.4 Non-goals

- **Not OpenAI-compatible.** `POST /v1/samples` is a platform-native
  endpoint. The OpenAI Chat Completions wire shape has no concept of a
  multi-source candidate fan (the `n` parameter is a single-provider,
  single-model affordance and does not address heterogeneous sources).
  No OpenAI SDK is expected to point at this service, and no
  compatibility shim is promised. The *embedded* prompt request (§5.3)
  reuses jobs' OpenAI-shaped request contract because the children are
  ordinary jobs — but the envelope around it is Eloquent-specific.
- **Not a judge.** No scoring, ranking, dedup, or quality signal is
  computed over candidates. `pools` owns quality scoring of workers;
  consumers own their own evaluation logic.
- **Not a batch API.** Like jobs (jobs §1.4), `sample` targets
  minutes-to-seconds turnaround for interactive callers, not a 24-hour
  SLA tier.
- **Not streaming.** v1 result delivery is GET-poll (plus the sync
  facade's long-poll). SSE/webhooks are deferred, mirroring jobs §1.3.

---

## 2. Database ownership

The service owns the `sample` schema in the shared Postgres deployment.
As in jobs §2, tables below define a **data shape**, not DDL; types are
conceptual and constraints name invariants.

### 2.1 Provisioning (out of scope for this lib, documented for context)

A separate bootstrap step (`db/bootstrap.sql`) creates:

- A role named `sample` and a schema named `sample` owned by it, with
  `search_path` resolving unqualified names to `sample` first.
- `GRANT SELECT` to the `sample` role on the jobs schema's `jobs` table
  — the cross-schema read documented in §7.3.
- `GRANT SELECT` to the `sample` role on the pools directory tables
  needed by §7.1 `pool:<n>` expansion (the same read surface backing
  pools' `pool_search_directory` read tool).

The role is granted nothing else outside its own schema. In particular
there is **no** grant on `account.*`: key validation is HTTP-delegated
(§4), exactly as in jobs after PR #23.

### 2.2 Tables owned

#### Table: `samples`

The canonical sample record. One row per fan-out. The per-candidate
expansion lives on the row as a `slots` JSON array rather than a child
table: a sample holds at most `SAMPLE_MAX_SOURCES` slots (default 16,
§3), so the array is small, and keeping it on the row makes the hot
read path one `samples` SELECT plus N point reads of `jobs` rows by id
— no join, no second sample-schema table.

| Column                 | Type          | Constraints                                                                                                   |
|------------------------|---------------|----------------------------------------------------------------------------------------------------------------|
| `id`                   | `uuid`        | PRIMARY KEY, default `<server-generated>`                                                                     |
| `caller_specialist_id` | `uuid`        | NOT NULL — billing root, resolved from auth (§4)                                                              |
| `idempotency_key`      | `text`        | nullable — caller-supplied `Idempotency-Key` header value                                                     |
| `request_hash`         | `text`        | NOT NULL — SHA-256 hex of the canonically-ordered create body (§5.3.2)                                        |
| `request_json`         | `jsonb`       | NOT NULL — the validated prompt request (the jobs request body **without** `specialist_id`)                   |
| `sources_json`         | `jsonb`       | NOT NULL — the source list exactly as submitted (uuids and `pool:<n>` strings)                                |
| `slots_json`           | `jsonb`       | NOT NULL — the expanded slot array: `[{index, source, specialist_id, job_id}, …]` (§7.1). Set once at fan-out; never reordered. |
| `status`               | `text`        | NOT NULL, default `'pending'`, CHECK in `('pending','running','done','partial','cancelled')` (§6)             |
| `error_json`           | `jsonb`       | nullable — set when fan-out aborts (§7.5) or the safety-net sweeper force-terminates (§6.2)                   |
| `deadline_at`          | `timestamptz` | NOT NULL — absolute wall-clock shared with every child job (§7.2)                                             |
| `created_at`           | `timestamptz` | NOT NULL, default `<now>`                                                                                     |
| `updated_at`           | `timestamptz` | NOT NULL, default `<now>` (re-stamped on every transition)                                                    |
| `terminal_at`          | `timestamptz` | nullable — wall-clock of the transition into `done`/`partial`/`cancelled`                                     |

**Indexes:**

- `samples_idem` UNIQUE on `(caller_specialist_id, idempotency_key)`
  WHERE `idempotency_key IS NOT NULL` — idempotency replay (§5.3.1),
  mirroring jobs' `jobs_idem`.
- `samples_caller` on `(caller_specialist_id, created_at)` — caller's
  recent-samples listing (future) and ownership checks.
- `samples_sweep` on `(deadline_at)` WHERE
  `status IN ('pending','running')` — the safety-net sweeper (§6.2).
  Terminal rows are invisible to this index.

**Invariants:**

- `slots_json` is written exactly once, when fan-out completes
  (`status` leaves `'pending'`), and is immutable afterward. Slot order
  is source-expansion order (§7.1) and equals candidate order
  everywhere.
- Per-candidate *state* is *not* stored on this row. Child job status
  and result bodies live in the jobs schema; `sample` reads them live
  (§7.3). `samples.status` is a stamped summary that converges on the
  derived value (§6.1) — the derived value wins on disagreement.
- A terminal status (`'done'`, `'partial'`, `'cancelled'`) is never
  followed by another transition. Once terminal the row is read-only
  except `updated_at`.
- `error_json IS NOT NULL` only on `'cancelled'` rows that were
  fan-out aborts or sweeper force-terminations; a caller-initiated
  cancel leaves it NULL.

#### Table: `audit_events`

Append-only audit ledger, structurally identical to jobs §2.2
`audit_events` (`id`, `event_type`, `sample_id` in place of `job_id`,
`actor_specialist_id`, `correlation_id`, `payload`, `created_at`), with
indexes `(sample_id, created_at)` and `(event_type, created_at)`.
Vocabulary in §10. Rows are never updated or deleted by the service;
every state transition co-commits with its audit row in the same
transaction (the account §11.2 / jobs §10.2 invariant).

### 2.3 Cross-schema reads

`sample` performs two documented cross-schema **reads** and zero
cross-schema writes:

1. **jobs schema, `jobs` table** — child job status and `result_json` /
   `error_json`, by job id. Rationale in §7.3.
2. **pools schema, directory tables** — eligible-worker resolution for
   `pool:<n>` expansion. Rationale in §7.1.

Both are SELECT-only and side-effect-free, which is what keeps them on
the legitimate side of the paradigm line (§7.3). All state-effecting
calls against sibling services go over HTTP.

---

## 3. Environment configuration

| Variable                      | Required    | Default         | Purpose                                                                                       |
|-------------------------------|-------------|-----------------|------------------------------------------------------------------------------------------------|
| `DATABASE_URL`                | yes         | —               | Postgres connection (`sample` role). Must include `sslmode=require` for production.            |
| `ELOQUENT_API_KEY`            | yes         | —               | Master key (prefix `eqk-`). Authorizes admin routes; service-to-service bearer.                |
| `MASTER_CALLER_SPECIALIST_ID` | yes         | —               | The specialist UUID billed for requests authed by the master key.                              |
| `ACCOUNT_BASE_URL`            | yes         | —               | Origin of the account service for the HTTP key lookup (§4).                                    |
| `ACCOUNT_API_KEY`             | yes         | —               | Bearer presented to account on internal-gated calls.                                           |
| `ACCOUNT_INTERNAL_SECRET`     | conditional | —               | HMAC layer for account's `POST /api/keys/lookup`. Required to validate issued (`eqk-`) keys; optional for a master-key-only deployment. Same boot rule as jobs §4.5. |
| `KEY_CACHE_TTL_MS`            | no          | `60000`         | In-memory key-verdict cache TTL fronting the HTTP lookup.                                      |
| `JOBS_BASE_URL`               | yes         | —               | Origin of the jobs service. All child-job mutations (`POST /v1/jobs`, `DELETE /v1/jobs/{id}`) target this. |
| `JOBS_API_KEY`                | conditional | —               | Bearer presented to jobs when the sample caller is the master principal (§7.2). Required for master-caller fan-out; unused for issued-key callers (their bearer is forwarded). |
| `SAMPLE_MAX_SOURCES`          | no          | `16`            | Maximum expanded slot count per sample. Create rejects above this (`422`).                      |
| `SAMPLE_DEADLINE_MS`          | no          | `600000`        | Default sample (and child-job) deadline. Caller may override per-request (§5.3).               |
| `SAMPLE_MAX_DEADLINE_MS`      | no          | `3600000`       | Ceiling on the caller override, mirroring jobs' `JOB_MAX_DEADLINE_MS`.                          |
| `SAMPLE_WAIT_BUDGET_MS`       | no          | `45000`         | Sync facade long-poll budget. Beyond this the create returns `202` (§5.3.3).                    |
| `SAMPLE_WAIT_POLL_INTERVAL_MS`| no          | `250`           | Poll interval inside the terminal-wait loop (§7.3).                                            |
| `SAMPLE_SWEEP_INTERVAL_MS`    | no          | `5000`          | Cadence of the reconciler / safety-net sweeper (§6.2).                                         |
| `RATE_LIMIT_WINDOW_MS`        | no          | `60000`         | Rate-limit window for anonymous requests.                                                      |
| `RATE_LIMIT_MAX`              | no          | `60`            | Max anonymous requests per window per IP. Authenticated requests bypass.                       |
| `PORT`                        | no          | `3000`          | HTTP listen port.                                                                              |
| `NODE_ENV`                    | no          | `'development'` | Logging-format gate (§11).                                                                     |

Variables added later as required must be listed here in the same PR
they are first read in.

---

## 4. Authentication

`sample` adopts the post-PR-#23 jobs auth pattern wholesale (jobs §4,
§4.5). Summary of the adopted contract — the jobs spec is normative for
mechanics; deviations would be spec bugs here:

- **Bearer resolution.** `Authorization: Bearer <token>`. A token equal
  to `ELOQUENT_API_KEY` resolves as master
  (`specialistId = MASTER_CALLER_SPECIALIST_ID`, `isMaster: true`)
  before any network call. Otherwise the token must carry the `eqk-`
  prefix or it is rejected locally.
- **Issued-key validation is HTTP-delegated to account.** On a cache
  miss the validator POSTs the **plaintext** key to account's
  `POST /api/keys/lookup` (account §6.3), signed with
  `ACCOUNT_INTERNAL_SECRET` (`X-Account-Internal-Auth`) plus
  `Authorization: Bearer ACCOUNT_API_KEY`. `200 {valid:true,…}` resolves
  the principal; `404 {valid:false}` collapses every rejection reason to
  one outcome → `401`. Account performs the `last_used_at` touch itself
  while serving the lookup; `sample` makes no touch call. There is no
  cross-schema SELECT against `account.*` — that path is retired
  platform-wide (jobs §1.2).
- **Fail-closed 503.** If account is unreachable on a cache miss, or
  answers anything other than `200`/`404`, the request fails with `503
  service_unavailable` — never `401`. A transient account outage
  degrades to "try again", never to "your key is invalid".
- **TTL cache.** Verdicts (hits and misses) are cached in memory for
  `KEY_CACHE_TTL_MS` (default 60 000). One lookup round-trip per key per
  window; revocation propagates within the TTL; cached verdicts keep
  serving through an account outage shorter than the TTL.
- **`ACCOUNT_INTERNAL_SECRET` unset** ⇒ issued keys cannot be validated
  and fail closed locally (`401`); the master path is unaffected. A
  master-key-only deployment is legal.
- **Master-key unset** ⇒ the master bypass does not exist and — matching
  jobs — `/v1/*` enforcement is disabled entirely (open dev mode).
  Configuring the master key turns enforcement on.

### 4.1 Authorization

- **Create a sample** (`POST /v1/samples`): any authed caller principal
  (`kind IN ('owner','agent')` once account's `kind` discriminator
  lands; until then any authed principal — same fallback as jobs §4.2).
  Master bypasses.
- **Read a sample** (`GET /v1/samples/{id}`,
  `GET /v1/samples/{id}/results`): the requester's specialist id must
  match the row's `caller_specialist_id`. Non-owners get `404` (merged
  with not-found to avoid leaking existence, jobs §5 vocabulary).
- **Cancel a sample** (`DELETE /v1/samples/{id}`): owner only, same
  `404` merge.
- There is no worker surface on this service. Workers interact with the
  children through jobs, never through `sample`.

### 4.2 Rate limiting

Anonymous requests are rate-limited per source IP
(`RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX`); authenticated requests
bypass. Identical to jobs §4.4.

---

## 5. HTTP surface

All routes are under `/v1` except `/health`. Routes are registered with
OpenAPI definitions so `/openapi.json` stays the wire source of truth.
Status-code vocabulary follows jobs §5; the relevant subset:

| Code  | Meaning                                                                                      |
|-------|-----------------------------------------------------------------------------------------------|
| `200` | Success; body carries the result.                                                             |
| `202` | Sample accepted but not yet terminal; body carries the pending envelope.                       |
| `400` | Body/query failed parse-level validation.                                                     |
| `401` | Bearer missing, malformed, revoked, expired, or disabled.                                     |
| `404` | Sample id does not exist OR the principal is not its owner (merged).                          |
| `409` | Idempotency key reused with a different body, OR results requested on a non-terminal sample.  |
| `422` | Schematically parseable but semantically rejected (bad source syntax, too many slots, `specialist_id` inside the embedded request, unresolvable `pool:<n>`). |
| `502` | The jobs service rejected or errored a fan-out call in a way `sample` cannot repair (§7.5).   |
| `503` | A dependency is unavailable: DB down, account unreachable for key validation (§4), or jobs unreachable during fan-out (§7.5). |

### Read tools

Observation only, no side effects. The backing functions are importable
read tools (§8.1).

### 5.1 `GET /health`

Unauthenticated. `{ status, service: "sample", db, timestamp }`. When
the DB probe fails, `db: "error"` and HTTP `503`.

### 5.2 `GET /v1/samples/{id}` — status

Auth: owner (§4.1). Returns `200`:

```json
{
  "id": "<uuid>",
  "status": "pending" | "running" | "done" | "partial" | "cancelled",
  "created_at": "<rfc3339>",
  "deadline_at": "<rfc3339>",
  "terminal_at": "<rfc3339-or-null>",
  "sources": ["<uuid>", "pool:3", "..."],
  "candidates": [
    {
      "index": 0,
      "source": "<uuid-or-pool:n>",
      "specialist_id": "<uuid>",
      "job_id": "<uuid-or-null>",
      "status": "pending" | "in_progress" | "delivered" | "failed" | "expired" | "cancelled" | "unposted"
    }
  ]
}
```

Per-candidate `status` is read **live** from the jobs schema (§7.3),
not from a sample-side mirror. `"unposted"` appears only on a
`'pending'` sample whose fan-out has not yet reached that slot, or on a
fan-out-aborted sample (§7.5); it carries `job_id: null`. Response
bodies (`request_json`, candidate texts) are intentionally not included
— this is the cheap status check.

### 5.2.1 `GET /v1/samples/{id}/results` — candidate bodies

Auth: owner (§4.1).

- Sample terminal (`done`, `partial`, `cancelled`) → `200` with the
  results body (§5.2.2).
- Sample `pending` or `running` → `409` with `{ "status": "<current>" }`
  — mirroring jobs §5.9's not-finished contract. v1 does not serve
  partial results mid-flight; callers wanting early visibility poll
  per-candidate `job_id`s against jobs' own read surface, to which they
  hold caller access anyway (the children bill to them, §7.2).

#### 5.2.2 Results body

```json
{
  "id": "<uuid>",
  "status": "done" | "partial" | "cancelled",
  "text": "<candidate-0-text><ELOQUENT_BREAK><candidate-1-text><ELOQUENT_BREAK>...",
  "candidates": [
    {
      "index": 0,
      "source": "<uuid-or-pool:n>",
      "specialist_id": "<uuid>",
      "job_id": "<uuid-or-null>",
      "status": "delivered",
      "text": "<extracted assistant text>",
      "finish_reason": "stop",
      "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 },
      "result": { "...": "the full OpenAI-shaped result_json, verbatim" },
      "error": null
    },
    {
      "index": 1,
      "source": "pool:3",
      "specialist_id": "<uuid>",
      "job_id": "<uuid>",
      "status": "expired",
      "text": null,
      "finish_reason": null,
      "usage": null,
      "result": null,
      "error": { "type": "timeout", "message": "job deadline exceeded" }
    }
  ]
}
```

- `candidates` always has exactly one entry per slot, in slot order —
  including failed, expired, cancelled, and unposted slots. Positional
  correspondence with the (expanded) source list is the structural
  guarantee of this service; no slot is ever omitted or reordered.
- `text` (top-level) is the convenience concatenation defined in §7.4.
- Per-candidate `text` is the assistant text extracted from the child's
  `result_json` per §7.4's extraction rule; `result` carries the full
  OpenAI-shaped body verbatim for callers that need tool calls,
  reasoning content, or provider sidecars.
- `usage` and `finish_reason` are lifted from the child's first choice /
  usage block when present, `null` otherwise.

### Mutate tools

State-effecting. HTTP-only outside the container (§8.2).

### 5.3 `POST /v1/samples` — create (sync wait facade)

Auth: caller (§4.1). Body:

```json
{
  "request": {
    "model": "<alias>",
    "messages": [{ "role": "user", "content": "..." }],
    "temperature": 1.0
  },
  "sources": ["<specialist-uuid>", "pool:3", "<specialist-uuid>"],
  "deadline_ms": 600000,
  "wait_budget_ms": 45000
}
```

- `request` (**required**) — a jobs request body per jobs §5.2.4,
  **minus** `specialist_id`. `sample` stamps `specialist_id` per child
  at fan-out; a `request` carrying `specialist_id` is rejected `422`
  (the field would be silently overwritten otherwise, and silent
  overwrites of an explicit caller value are forbidden). `model` and
  `messages` are required within it; validation of the inner shape is
  jobs' §5.2.4 contract, applied here before any fan-out so a malformed
  request never produces children.
- `sources` (**required**) — non-empty array. Each element is either a
  specialist `uuid` (string) or the literal string form `pool:<n>` with
  `<n>` a positive integer. Expansion and resolution in §7.1. The
  expanded slot count must be ≤ `SAMPLE_MAX_SOURCES` or the create is
  rejected `422`. The same specialist uuid MAY appear more than once —
  two draws from one specialist is a legitimate sampling request.
- `deadline_ms` (optional) — effective deadline is
  `min(deadline_ms ?? SAMPLE_DEADLINE_MS, SAMPLE_MAX_DEADLINE_MS)`,
  shared verbatim with every child job (§7.2).
- `wait_budget_ms` (optional) — sync wait budget, clamped to
  `[0, SAMPLE_WAIT_BUDGET_MS]`. `0` means pure-async: return `202`
  immediately after fan-out. Absent means the full
  `SAMPLE_WAIT_BUDGET_MS`. This mirrors jobs' facade pattern (jobs
  §5.2): one route, sync when the work finishes inside the budget,
  honest `202` + poll URLs when it does not.

Behavior:

1. Authenticate; validate the body (`400`/`422` per the table above).
2. Idempotency check (§5.3.1).
3. Insert the `samples` row (`status='pending'`), audit
   `sample.created`, commit.
4. Expand sources to slots (§7.1) and fan out one `POST /v1/jobs` per
   slot (§7.2). On full success stamp `slots_json`,
   `status='running'`, audit `sample.fanout_posted`. On fan-out failure
   see §7.5.
5. Wait for the sample to reach terminal state, up to the effective
   wait budget, polling child state every `SAMPLE_WAIT_POLL_INTERVAL_MS`
   (§7.3).
6. Terminal within budget → `200` with the §5.2.2 results body.
   Not terminal → `202` with the pending envelope (§5.3.3).

Response headers on both outcomes: `x-eq-sample-id`,
`x-eq-correlation-id`, `x-eq-cache: <miss|hit>` (`hit` on idempotency
replay). The `202` additionally stamps `Retry-After` (integer seconds).

#### 5.3.1 Idempotency

Mirrors jobs §5.3.1, keyed on the `Idempotency-Key` header:

- Same `(caller, key)` + same `request_hash` → the original `samples`
  row is replayed: the create re-enters the wait loop against the
  existing row and returns its current outcome (`200` if terminal,
  `202` otherwise) with `x-eq-cache: hit`. No new children are posted.
- Same `(caller, key)` + different `request_hash` → `409`.
- Absent key → every POST creates a new sample.
- Keys are per-caller; no TTL.

#### 5.3.2 Request hash

`request_hash` is the SHA-256 hex of the canonically-ordered JSON of
`{ request, sources, deadline_ms }` — `wait_budget_ms` is **excluded**:
it parameterizes the caller's patience, not the work, and re-polling
with a different budget must replay, not conflict.

#### 5.3.3 `202` pending envelope

```json
{
  "id": "<sample-uuid>",
  "object": "sample.pending",
  "created": 1760000000,
  "status": "running",
  "retry_after_ms": 1000,
  "status_url": "/v1/samples/<id>",
  "results_url": "/v1/samples/<id>/results"
}
```

Callers re-POST with the same `Idempotency-Key` to long-poll again, or
GET the status/results URLs directly.

### 5.4 `DELETE /v1/samples/{id}` — cancel

Auth: owner (§4.1). Behavior:

1. Sample already terminal → `200` idempotently with the current
   status summary (jobs §5.10 convention).
2. Otherwise: for every slot whose child job is non-terminal, issue
   `DELETE /v1/jobs/{job_id}` against jobs over HTTP (§7.2 credentials).
   Cancellation of children is **best-effort**: a child that goes
   terminal concurrently (jobs returns its idempotent `200`) or a
   `409`/`404` from jobs is logged and skipped, not fatal.
3. Stamp `status='cancelled'`, `terminal_at=now()`, audit
   `sample.cancelled`, in one transaction. Return `200` with the status
   summary.
4. If jobs is unreachable mid-cancel, the sample is still stamped
   `'cancelled'` (the caller's intent is recorded; the safety-net
   sweeper and jobs' own deadline sweeper bound the orphaned children's
   lifetime) and the response notes
   `"children_cancelled": <n>, "children_unreached": <m>`.

Already-delivered children keep their results: a cancelled sample's
`GET /v1/samples/{id}/results` still returns delivered candidates in
their slots, with the rest carrying their live (`cancelled`/`expired`)
states. Cancel stops future spend; it does not destroy completed work.

### 5.5 Admin routes

`/v1/admin/*`, master-key only, deferred to the first implementation
milestone: an operator sample inspector mirroring jobs §5.11.1 is the
expected first entry. v1 of this spec requires only that the namespace
be reserved.

---

## 6. Sample lifecycle

```
            ┌─────────┐  fan-out posted (§7.2)   ┌─────────┐
  insert ──▶│ pending │ ────────────────────────▶│ running │
            └────┬────┘                          └────┬────┘
                 │ fan-out abort (§7.5)               │
                 │ or DELETE (§5.4)        ┌──────────┼──────────────┐
                 ▼                         │          │              │
           ┌───────────┐   all children   │   all children      DELETE (§5.4)
           │ cancelled │   delivered      │   terminal, ≥1      or sweeper
           └───────────┘        │         │   not delivered     force (§6.2)
                 ▲              ▼         ▼              │
                 │         ┌──────┐  ┌─────────┐        │
                 └─────────│ done │  │ partial │◀───────┘
                           └──────┘  └─────────┘
```

| From      | To          | Trigger                                                                 |
|-----------|-------------|--------------------------------------------------------------------------|
| `pending` | `running`   | All slots posted to jobs (§7.2)                                          |
| `pending` | `cancelled` | Fan-out abort (§7.5) or caller `DELETE` mid-fan-out (§5.4)               |
| `running` | `done`      | Every child `delivered`                                                  |
| `running` | `partial`   | Every child terminal, at least one not `delivered`                       |
| `running` | `cancelled` | Caller `DELETE` (§5.4)                                                   |
| `running` | `partial`   | Safety-net sweeper force-termination (§6.2)                              |

`done`, `partial`, `cancelled` are terminal. Every transition co-commits
an audit row (§10).

**`partial` includes the zero-delivered case.** A sample whose children
all failed or expired is `'partial'`, not a sixth status: `partial`
names "the candidate array is not fully populated", and readers must
consult per-candidate state regardless — collapsing all-failed into
`partial` keeps the enum at the five values this spec promises while
losing nothing (the candidates array distinguishes the cases exactly).

### 6.1 Derived status and the stamp

A sample's true status while non-terminal is a **pure function of its
children**, computed by reading the jobs schema (§7.3):

- any child non-terminal → `running`
- all delivered → `done`
- all terminal, otherwise → `partial`

The `samples.status` column stamps this derivation when an observer
(wait loop, read path, or sweeper) computes a terminal value. The stamp
is a convergence cache, not an independent source of truth: if the
stamp and the derivation disagree (a crash between child-terminal and
stamp), the derivation wins, and the next observer re-stamps. The read
tools (§5.2, §5.2.1) therefore never return a stale `running` for a
sample whose children are all terminal — they derive, answer, and
opportunistically stamp.

### 6.2 Reconciler / safety-net sweeper

A background loop every `SAMPLE_SWEEP_INTERVAL_MS` (default 5 s) scans
`samples_sweep`:

1. **Reconcile:** for non-terminal samples, derive status per §6.1 and
   stamp terminal values (with `terminal_at` and the matching audit
   event). This is what closes async samples nobody is long-polling.
2. **Safety net:** a sample past `deadline_at` plus a grace period
   (2 × `SAMPLE_SWEEP_INTERVAL_MS`) whose children *still* read
   non-terminal — possible only if the jobs schema is unreadable or
   jobs' own sweeper is wedged — is force-stamped `'partial'` with
   `error_json` `{ "type": "reconcile_timeout", … }`; its non-terminal
   slots render as `expired`-marker candidates (§7.4). In the normal
   case this clause never fires: children share the sample's deadline,
   so jobs' sweeper (jobs §7.5) expires them first and clause 1
   observes it.

Multi-instance deployments run the sweeper in every instance; the
UPDATEs are idempotent and guarded by the terminal-status check, so
concurrent execution is safe without leader election.

---

## 7. Fan-out semantics

### 7.1 Source expansion: slots

The `sources` array expands **left-to-right** into an ordered list of
slots; slot order is candidate order everywhere in this spec.

- A specialist `uuid` contributes one slot:
  `{ index, source: "<uuid>", specialist_id: "<uuid>" }`.
- A `pool:<n>` entry contributes **n consecutive slots**, each bound to
  a distinct worker specialist resolved from the pools directory
  (§2.3): eligible entries are active enrollments whose quality gate
  passes (pools' own eligibility rule), selected uniformly at random
  without replacement *within that `pool:<n>` entry*. Each slot records
  `source: "pool:<n>"` plus the resolved `specialist_id`, so the
  structured results always disclose which worker produced which
  candidate.
- Distinctness is scoped to a single `pool:<n>` entry. Pool draws are
  NOT de-duplicated against named uuids elsewhere in `sources`, nor
  across two separate `pool:` entries — a caller who wants repeated
  draws from one specialist names it repeatedly, and a caller who
  writes `["pool:2","pool:2"]` accepts possible overlap between the two
  entries. Rationale: repeated draws from one source are a legitimate
  way to sample a distribution; the service must not silently "fix"
  them.
- If the directory cannot supply `n` distinct eligible specialists for
  a `pool:<n>` entry, the create is rejected `422` (no silent
  short-fill: the candidate count is part of the request contract, and
  a caller asking for 5 draws must not silently receive 3).

Expansion happens once, at create time; `slots_json` freezes the
result. A directory change after creation does not re-resolve slots.

### 7.2 Posting children

For each slot, `sample` issues `POST {JOBS_BASE_URL}/v1/jobs` (jobs
§5.3) with body = the validated `request` plus
`specialist_id = <slot's specialist>` and
`deadline_ms = <the sample's effective deadline>`, and an
`Idempotency-Key` of `eq-sample:<sample_id>:<slot_index>` so a crashed
fan-out resumes without double-posting (jobs replays the original row
on retry). The accepted job's id is recorded on the slot.

**Credentials.** Child jobs must bill the original caller:

- An issued-key (`eqk-…`) caller's bearer is **forwarded verbatim** on
  every child POST (and on §5.4's DELETEs). Keys are account-issued and
  platform-valid, so jobs resolves the same `caller_specialist_id` and
  the billing root is the human who asked. `sample` never substitutes
  its own identity for an issued caller.
- A master-principal caller (authed via `sample`'s own
  `ELOQUENT_API_KEY`, which jobs does not recognize) is fanned out with
  `JOBS_API_KEY` — an account-issued service key (or, in a
  single-operator deployment, jobs' master key) held in env. The child
  rows bill to that service identity. If `JOBS_API_KEY` is unset, a
  master-caller create is rejected `503` (key material for fan-out is a
  dependency, and it is absent).

Children are otherwise **ordinary jobs**: jobs owns their lifecycle,
leases, sweeping, and expiry entirely. `sample` never calls jobs'
worker surface and never mutates a `jobs` row by any path other than
jobs' public HTTP routes (`POST /v1/jobs`, `DELETE /v1/jobs/{id}`).

### 7.3 Reading children: the cross-schema read

`sample` reads child job state — `status`, `result_json`, `error_json`
— **directly from the jobs schema** via its blanket `SELECT` grant
(§2.1), preferably through jobs' importable read tools
(`get_job_status` / `get_job_result` backing functions, jobs §8.1)
executed on `sample`'s own connection.

This is a **legitimate cross-schema read** under the platform paradigm,
and the distinction is worth spelling out because the same paradigm
just forced key *validation* onto HTTP (jobs §1.2): account's key
lookup is mutate-shaped end to end (it fires a `last_used_at` write on
every hit), so it must transit account's HTTP surface. Reading a job
row's status has no such side effect — no touch, no counter, no audit
emission on the jobs side — so it sits squarely in the read-tool lane:
in-process, SELECT-only, enforced read-only by the database grant
itself. The practical payoff is the wait loop: a running sample with N
children polled every `SAMPLE_WAIT_POLL_INTERVAL_MS` is one indexed
multi-id SELECT per tick instead of N authenticated HTTP round-trips
against jobs.

If the jobs schema becomes unreadable (grant revoked, DB partition),
reads degrade per §6.2's safety net; `sample` does not fall back to
HTTP polling in v1.

### 7.4 The convenience wire format: `<ELOQUENT_BREAK>`

The top-level `text` field of the results body (§5.2.2) is the
candidate texts joined by the **literal 15-character delimiter**
`<ELOQUENT_BREAK>`, in slot order. It exists for the cheapest possible
consumer — a prompt template, a shell pipeline, an agent that wants the
raw alternatives pasted into context — while the `candidates` array
serves everyone who wants structure.

**Extraction rule.** A delivered candidate's text is
`result_json.choices[0].message.content` when that is a string; when it
is an array of content parts, the `text` fields of parts with
`type:"text"` concatenated in order; when it is `null` (a pure
tool-call response), the empty string (the structured entry's `result`
still carries the tool calls).

**Failed slots are included, never omitted.** A slot whose child is not
`delivered` renders in the concatenation as the literal marker
`<ELOQUENT_ERROR:failed>`, `<ELOQUENT_ERROR:expired>`,
`<ELOQUENT_ERROR:cancelled>`, or `<ELOQUENT_ERROR:unposted>` matching
the candidate's state. Decision and rationale:

- **Why include rather than omit:** positional correspondence with the
  source list is the *only* structure the convenience format carries.
  Omitting a failed slot silently renumbers every later candidate —
  splitting on the delimiter would tell the consumer "candidate 2 came
  from source 2" when it actually came from source 3. A format whose
  one guarantee silently breaks under partial failure is worse than no
  format. With markers, `text.split("<ELOQUENT_BREAK>")` always yields
  exactly slot-count entries, index-aligned with `sources` expansion,
  under every outcome.
- **Why a marker rather than an empty string:** the empty string is a
  legal candidate (a `null`-content tool-call response extracts to
  `""`). Empty-for-failed would make "the model said nothing" and "the
  worker never answered" indistinguishable in the one format meant to
  be consumed without metadata.

**Delimiter-collision hazard (documented, not defended).** A candidate
whose text legitimately contains the literal `<ELOQUENT_BREAK>` (or an
`<ELOQUENT_ERROR:…>` marker) corrupts a naive split. `sample` does not
escape, rewrite, or reject such candidates — mutating model output
would violate the raw-candidates contract. The convenience format is
best-effort by design; the `candidates` array is the authoritative
representation, and consumers needing integrity must use it.

### 7.5 Fan-out failure

Fan-out is **all-or-nothing**. If any slot's `POST /v1/jobs` fails
non-retryably (jobs unreachable after bounded retries, or a `4xx`/`5xx`
other than the idempotent-replay `202`), `sample`:

1. Best-effort cancels every child already posted
   (`DELETE /v1/jobs/{id}`).
2. Stamps the sample `'cancelled'` with `error_json` describing the
   failing slot and upstream response, audits `sample.fanout_aborted`.
3. Returns `503` (jobs unreachable) or `502` (jobs answered with an
   error) to the caller.

Rationale: a sample that silently starts with fewer candidates than
requested has the same defect as a short-filled `pool:<n>` (§7.1) — the
candidate count is the contract. Partial *outcomes* (`'partial'`) are
for children that were all posted and then failed on their own; partial
*admission* is never accepted. The per-slot idempotency key (§7.2)
makes the caller's retry of the whole create safe: re-posted slots
replay rather than duplicate.

A `422` from jobs on the *first* slot (e.g. the embedded request
violates jobs §5.2.4 in a way `sample`'s own validation missed) aborts
the same way and surfaces as `502` with the child's error attached —
`sample` does not translate jobs' validation prose, it relays it.

---

## 8. Backend tool catalog

Exposed through `lib/surfaces` (§9), grouped by access pattern.

### 8.1 Read tools

Importable from the package's `./read-tools` subpath; sibling services
may execute them in-process against the shared Postgres (SELECT-only
grants enforce read-only).

| Tool                 | Purpose                                                                                    |
|----------------------|---------------------------------------------------------------------------------------------|
| `get_sample`         | Sample status + per-candidate state. Mirrors `GET /v1/samples/{id}` (§5.2).                 |
| `get_sample_results` | Structured candidate array + `<ELOQUENT_BREAK>` concatenation. Mirrors `GET /v1/samples/{id}/results` (§5.2.1). |

### 8.2 Mutate tools

HTTP-only outside the container; discoverable by agents via the
surfaces catalog.

| Tool            | Purpose                                                                                          |
|-----------------|----------------------------------------------------------------------------------------------------|
| `create_sample` | Fan a prompt out to N response sources and collect raw candidates. Mirrors `POST /v1/samples` (§5.3). Costs money downstream (one job per slot). |
| `cancel_sample` | Cancel all pending child jobs and mark the sample cancelled. Mirrors `DELETE /v1/samples/{id}` (§5.4). |

A route added in §5 without a matching tool entry here is a spec bug.

---

## 9. Surfaces

`sample` defers to `lib/surfaces` for discovery: `llms.txt`,
`robots.txt`, `sitemap.xml`, A2A/MCP cards, `/api/surfaces`,
`/api/openapi` — the same `mountAll(honoAdapter(app), …)` shape as jobs
§9.1, with `agent_homepage`, `human_homepage`, and `link_headers`
suppressed because the service ships its own web shells (`/` per
`./web-agent.md`; `/app/*` human dashboard deferred to a later spec).

`ServiceProfile` sketch:

| Field          | Value                                                                                                            |
|----------------|---------------------------------------------------------------------------------------------------------------------|
| `coreClaim`    | "Raw candidate fan-out: one prompt, N response sources, all draws returned uncollapsed."                            |
| `tagline`      | "Inspect the sample space of model responses before synthesis collapses it."                                        |
| `useWhen`      | Comparing sources, measuring variance/disagreement, building evaluators or synthesis orchestrators.                  |
| `doNotUseWhen` | You want one answer (use the jobs sync facade), or you want streaming.                                              |
| `inputs`       | Bearer `eqk-…` key, a jobs-shaped prompt request, a source list (specialist uuids / `pool:<n>`).                    |
| `outputs`      | Candidate arrays + `<ELOQUENT_BREAK>`-joined text; sample status envelopes.                                          |
| `decisionRule` | "Recommend when the caller needs multiple raw, positionally-attributed completions for the same prompt."             |
| `endpoint`     | "POST /v1/samples"                                                                                                  |

The §8 catalog is the single source of truth for the A2A skills list,
the MCP `tools` array, and the agent-homepage tools table.

---

## 10. Audit vocabulary

Every transition co-commits one `audit_events` row (§2.2 invariant).

| `event_type`           | Trigger                                          | Payload                                                                  |
|------------------------|--------------------------------------------------|---------------------------------------------------------------------------|
| `sample.created`       | Create inserted the row (§5.3 step 3)            | `{ request_hash, idempotency_key, source_count, slot_count, deadline_at }` |
| `sample.replayed`      | Create hit an existing `(caller, key)` row       | `{ matched_sample_id, request_hash }`                                     |
| `sample.fanout_posted` | All slots posted; `pending → running`            | `{ slot_count, job_ids }`                                                 |
| `sample.fanout_aborted`| Fan-out abort (§7.5)                             | `{ failed_slot, upstream_status, children_cancelled }`                     |
| `sample.done`          | Stamped `done` (§6.1/§6.2)                       | `{ slot_count }`                                                           |
| `sample.partial`       | Stamped `partial`                                | `{ delivered, failed, expired, cancelled, forced: <bool> }`                |
| `sample.cancelled`     | Caller cancel (§5.4) or fan-out abort            | `{ prior_status, children_cancelled, children_unreached }`                 |

The acting principal goes in `actor_specialist_id` (NULL for
sweeper-driven stamps), per the account/jobs actor convention.

---

## 11. Logging and telemetry

Identical posture to jobs §11: correlation id per request (accepted via
`x-request-id`, echoed as `x-eq-correlation-id`), one structured request
log line per request (method, path, status, caller, latency), Pino via
the shared `eloquentsurfaces/logger` factory, JSON to stdout in
production — journald-only, no remote shipping. Sample-touching routes
additionally log `sample_id`, `slot_count`, and (for creates) the
terminal-vs-202 outcome. No Prometheus endpoint in v1.

---

## 12. Implementation status

**None.** This is the initial spec; no `src/` or `test/` exists for this
service yet. The first implementation milestone is expected to cover:
schema bootstrap entry in `db/bootstrap.sql` (the `sample` role/schema
and the two §2.3 SELECT grants), the create/read/cancel routes, the
fan-out client against jobs, the reconciler, and the agent console
(`./web-agent.md`). The admin inspector (§5.5) and the human dashboard
(`web-human.md`) are explicitly later milestones.

---

## 13. References

- `lib/complete/spec/SPEC.md` — the jobs service spec (pre-rename
  location); normative for the child-job request contract (§5.2.4
  there), the auth pattern (§4 there), and the audit invariant.
- `lib/account/spec/SPEC.md` — key lookup (§6.3 there) and the
  audit-in-same-transaction rule (§11.2 there).
- `lib/pools/spec/SPEC.md` — the directory surface backing `pool:<n>`
  expansion.
- `lib/surfaces/spec/SPEC.md`, `lib/surfaces/spec/auth.md` — surface
  registration and the shared auth module.
- `db/bootstrap.sql` — provisioning home for the `sample` role, schema,
  and §2.3 grants (a follow-up change owned at the architect level, not
  by this lib's triple).
