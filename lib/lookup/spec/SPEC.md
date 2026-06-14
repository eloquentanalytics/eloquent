# Lookup Library Specification

Language-neutral specification for the `lookup` library in the Eloquent monorepo.
This document describes what the library *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

Lookup is a key-value store where the value is figured out by LLMs and
gets better over time. The interface is:

```
GET /api/lookup/:key?confidence=0.7&prompt=How+much+does+a+mass+gainer+cost
```

You get back either a value with a confidence score, or null if nothing
meets your confidence threshold. That's the whole read path.

Under the hood, each key has a history of **assessments** — individual
attempts by LLMs (or humans, or imports) to determine what the value
should be. Each assessment records what model made it, what it thought,
how confident it was, what it cost, and its reasoning. A read walks
the history newest-first and returns the first non-outlier assessment
whose decayed confidence still clears the caller's threshold.

The key is usually a hash but can be any string. The value is always
text (the caller interprets it). The prompt tells the system how to
figure out the value if it doesn't know yet or if confidence has decayed
below the requested threshold.

### 1.1 What it owns

- **Keys and their assessment histories** in Postgres.
- **A read-time picker** that walks the history newest-first and
  returns the first non-outlier assessment whose decayed confidence
  clears the caller's threshold.
- **A refresh mechanism** that re-assesses keys whose confidence has
  decayed.

### 1.2 What it does NOT own

- **Inference dispatch.** It calls the `jobs` service when it needs an LLM.
- **Identity or billing.** Account.
- **Domain semantics.** Lookup doesn't know what the keys mean. A key
  could be a channel's CPC benchmark, a model's parameter count, or the
  answer to "what color is the sky." The caller owns the meaning.
- **Operational data.** Things that are created by user actions and have
  a single authoritative value (a campaign budget, a poll result, an API
  key) don't belong here. Lookup is for knowledge that is uncertain,
  decays, or benefits from multiple observations.

### 1.3 The LLM cost principle

Every lookup that triggers an assessment costs tokens. The service
records the `model`, `input_tokens`, and `output_tokens` per
assessment so costs can be triangulated later against a token-price
table. A caller can also write a value directly (manual assessment) at
zero LLM cost.

> **Status: deferred — cost_usd computation.** The `cost_usd` column
> exists and is populated but is currently fixed at `0`. Converting
> token counts to USD requires a per-model price table that does not
> yet exist in the service. Once that table is available, cost can be
> derived from `input_tokens × input_rate + output_tokens ×
> output_rate` at insert time. `total_cost_usd` on the `keys` table
> (§3.1) is therefore also `0` for all LLM assessments at present.
> Manual and import assessments have always had `cost_usd = 0`.

### 1.4 Non-goals

- **Not a cache.** Values have provenance and history, not just a TTL.
- **Not a vector store.** Keys are exact-match strings, not embeddings.
- **Not a knowledge graph.** No relationships between keys.
- **Not a database.** No schemas, no joins, no transactions across keys.

---

## 2. Interface

### Read tools

The endpoints in this group observe state. Their backing functions are
read tools: sibling services may import them and call them in-process
against the shared Postgres — cross-schema grants are SELECT-only, so
the database itself enforces read-only access. Subsection numbering is
preserved from the pre-reorganization layout so existing
cross-references remain valid.

### 2.1 Read: `GET /api/lookup/:key`

The primary interface. Returns the resolved value for a key, or null.

**Query parameters:**

| Param | Type | Default | Purpose |
|-------|------|---------|---------|
| `confidence` | `number` | `0.0` | Minimum confidence threshold. If the resolved confidence is below this, return `null` instead of the value. |
| `max_age` | `text` | — | Maximum acceptable age of the most recent assessment, as a duration string (e.g. `24h`, `7d`, `30m`). If the last assessment is older than this, a new one is triggered regardless of confidence. This is the common case — most callers want "give me the value, but make sure you've checked at least once in the last day." |
| `prompt` | `text` | — | How to figure out the value. If provided, saved to the prompt history and used for this assessment. If omitted, the most recent prompt for this key is reused. If the key has never had a prompt, no LLM assessment can be triggered. |
| `sync` | `boolean` | `true` | If `true` and an assessment is triggered, block until the LLM assessment completes and return the result. If `false`, enqueue the assessment and return immediately with whatever is currently available. |

**Response:**

```json
{
  "key": "abc123",
  "value": "8.86",
  "confidence": 0.82,
  "assessed_at": "2026-06-01T12:00:00Z",
  "assessment_count": 5,
  "cost_usd": 0
}
```

`assessed_at` is the timestamp of the assessment that was picked.
`confidence` is its raw confidence decayed to read time. `cost_usd` is
the cumulative cost across all assessments for this key (see §1.3;
currently `0` for all keys while cost computation is deferred).

Or, if no assessment clears the threshold (or no assessments exist and
no prompt was provided):

```json
{
  "key": "abc123",
  "value": null,
  "confidence": 0.0,
  "assessed_at": null,
  "assessment_count": 0,
  "cost_usd": 0
}
```

**Prompt resolution order:**

1. If `prompt` is provided in the request, use it. Save it to the
   prompt history for this key (§3.3).
2. If `prompt` is omitted, use the most recent prompt from the key's
   prompt history.
3. If the key has no prompt history, no LLM assessment can be
   triggered — return whatever is currently resolved (or null).

**An assessment is triggered when any of these are true:**

1. The key doesn't exist (and a prompt is available).
2. No existing assessment clears the requested `confidence` threshold
   when decayed to now (i.e. the picker would return null).
3. The most recent assessment is older than `max_age`.

If none of those are true, the picked value is returned immediately —
no wasted tokens. If a new prompt was provided it is still saved to the
prompt history for future use even when no assessment is triggered.

**Typical call pattern:**

```
GET /api/lookup/ads:google_ads:cpc?confidence=0.6&max_age=24h
```

"Give me the value if you're at least 60% confident, and make sure
you've checked in the last 24 hours." This is the common case. The
caller doesn't need to provide a prompt every time — the system
remembers how to figure it out from the prompt history.

### 2.4 Prompts: `GET /api/lookup/:key/prompts`

Returns the prompt history for a key — every prompt that has been
registered, newest first.

**Response:**

```json
{
  "key": "abc123",
  "prompts": [
    {
      "id": "...",
      "prompt": "What is the current average CPC for Google Ads search in USD? Give a single number.",
      "created_at": "2026-06-01T12:00:00Z"
    },
    {
      "id": "...",
      "prompt": "What is the current average CPC for Google Ads search in USD?",
      "created_at": "2026-05-01T08:00:00Z"
    }
  ]
}
```

### 2.5 History: `GET /api/lookup/:key/history`

Returns the raw assessment history for a key.

**Query parameters:** `limit` (default 20, max 100), `offset`.

**Response:**

```json
{
  "key": "abc123",
  "assessments": [
    {
      "id": "...",
      "value": "8.86",
      "confidence": 0.85,
      "source": "llm",
      "model": "claude-sonnet-4",
      "reasoning": "Based on 2026 B2B SaaS benchmarks...",
      "input_tokens": 1100,
      "output_tokens": 320,
      "cost_usd": 0,
      "assessed_at": "2026-06-01T12:00:00Z"
    },
    {
      "id": "...",
      "value": "9.10",
      "confidence": 0.70,
      "source": "llm",
      "model": "gpt-4o",
      "reasoning": "Industry average CPC for SaaS keywords...",
      "input_tokens": 780,
      "output_tokens": 200,
      "cost_usd": 0,
      "assessed_at": "2026-05-15T08:00:00Z"
    }
  ]
}
```

`input_tokens` and `output_tokens` are the token counts reported by
the LLM for this assessment. `cost_usd` is `0` while cost computation
is deferred (§1.3); the token counts are recorded so cost can be
triangulated later.

### 2.7 List: `GET /api/lookup`

List keys. Primarily for admin/debugging.

**Query parameters:** `prefix` (filter keys by prefix — literal characters, not LIKE wildcards; e.g. a prefix containing `_` matches keys with a literal underscore at that position, not any single character), `stale`
(boolean, filter to keys needing refresh), `limit`, `offset`.

### Mutate tools

The endpoints in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 2.2 Write: `POST /api/lookup/:key`

Write a value directly. This creates a manual assessment — no LLM
involved.

**Body:**

```json
{
  "value": "8.86",
  "confidence": 0.95,
  "reasoning": "From Google Ads benchmark report Q1 2026"
}
```

`confidence` defaults to `1.0` for manual writes (the caller knows what
they're writing). `reasoning` is optional but useful for audit.

### 2.3 Assess: `POST /api/lookup/:key/assess`

Explicitly trigger an LLM assessment without reading the value.

**Body:**

```json
{
  "prompt": "What is the current average CPC for Google Ads search in USD?",
  "model": "claude-sonnet-4"
}
```

Both fields are optional. `prompt` follows the same resolution order as
the read path — if omitted, the most recent prompt from history is used.
If provided, it's saved to the prompt history. `model` defaults to the
service's configured default. Returns the assessment that was created.

### 2.6 Delete: `DELETE /api/lookup/:key`

Removes a key and all its assessments and prompts. Hard delete.


---

## 3. Database

The service owns the `lookup` schema.

### 3.1 Table: `keys`

The `keys` table holds per-key metadata and denormalized counters. It
does NOT hold a "current value" snapshot — the picked value is computed
at read time from `assessments` (§4). This avoids any
cache-coherency between writes and the snapshot.

| Column | Type | Constraints |
|--------|------|-------------|
| `key` | `text` | PRIMARY KEY |
| `assessment_count` | `integer` | NOT NULL, default `0` — denormalized count of rows in `assessments` for this key |
| `total_cost_usd` | `numeric` | NOT NULL, default `0` — cumulative cost of all assessments |
| `halflife_hours` | `integer` | nullable — confidence decay rate. If set, confidence decays exponentially over time. If null, no decay. |
| `last_assessed_at` | `timestamptz` | nullable — `assessed_at` of the newest assessment |
| `next_refresh_at` | `timestamptz` | nullable — when to next re-assess. See §3.1.1 for maintenance rules. |
| `refresh_interval_hours` | `integer` | nullable — auto-refresh cadence. Null means manual only. |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `keys_stale` on `(next_refresh_at)` WHERE `next_refresh_at IS NOT NULL`.
- `keys_prefix` on `(key text_pattern_ops)` — supports prefix queries.

#### 3.1.1 `next_refresh_at` maintenance

`next_refresh_at` is maintained in two places:

1. **`insertAssessment`** — after each successful assessment, if
   `refresh_interval_hours IS NOT NULL`, set
   `next_refresh_at = assessed_at + refresh_interval_hours`.
   If the interval is null, leave `next_refresh_at` unchanged.

2. **`PATCH /api/lookup/:key` (update `refresh_interval_hours`)**:
   - **Interval set from null → N**: set
     `next_refresh_at = now() + N hours` immediately so the key
     enters the scheduler queue without waiting for an assessment.
   - **Interval cleared (set → null)**: set `next_refresh_at = NULL`
     immediately so the scheduler never re-selects this key
     (prevents unbounded re-assessment spend).
   - **Interval changed N → M** (both non-null): set
     `next_refresh_at = now() + M hours` so the new cadence takes
     effect immediately.

#### 3.1.2 `findDueKeys` guard

`findDueKeys` MUST include the predicate
`AND refresh_interval_hours IS NOT NULL`. A key whose interval is null
must never be returned as due even if it somehow carries a stale
`next_refresh_at` value (defensive guard against data races or
incorrect migrations).

The counters (`assessment_count`, `total_cost_usd`, `last_assessed_at`)
are maintained in the same transaction as the assessment insert. They
exist to keep `GET /api/lookup` and admin stats cheap; reads of the
picked value never depend on them.

### 3.2 Table: `assessments`

Append-only. The history of everything that's been observed about a key.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `key` | `text` | NOT NULL, FK → `keys(key)` ON DELETE CASCADE |
| `value` | `text` | NOT NULL |
| `confidence` | `numeric` | NOT NULL, CHECK `>= 0 AND <= 1` |
| `source` | `text` | NOT NULL, CHECK in `('llm', 'manual', 'import')` |
| `model` | `text` | nullable — which LLM (e.g. `claude-sonnet-4`) |
| `prompt` | `text` | nullable — the prompt used |
| `prompt_hash` | `text` | nullable — SHA-256 of the prompt |
| `reasoning` | `text` | nullable — the LLM's reasoning or the human's explanation |
| `input_tokens` | `integer` | NOT NULL, default `0` |
| `output_tokens` | `integer` | NOT NULL, default `0` |
| `cost_usd` | `numeric` | NOT NULL, default `0` |
| `latency_ms` | `integer` | nullable |
| `is_outlier` | `boolean` | NOT NULL, default `false` |
| `assessed_at` | `timestamptz` | NOT NULL, default `<now>` |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `assessments_key_time` on `(key, assessed_at DESC)` — the primary query path.
- `assessments_cost` on `(cost_usd)` WHERE `cost_usd > 0`.

Partitioning note: if the table grows past millions of rows, partition
by `assessed_at` (monthly range). Append-only makes this clean.

### 3.3 Table: `prompts`

Append-only history of prompts used to assess a key. The most recent
row is the active prompt — used when a caller doesn't provide one.
Keeping the history lets you see how the question itself has evolved
over time, and lets you correlate assessment quality with prompt changes.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `key` | `text` | NOT NULL, FK → `keys(key)` ON DELETE CASCADE |
| `prompt` | `text` | NOT NULL |
| `prompt_hash` | `text` | NOT NULL — SHA-256 of the prompt text |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `prompts_key_time` on `(key, created_at DESC)` — most recent prompt per key.
- `prompts_hash` on `(key, prompt_hash)` — dedup check: if the caller
  provides a prompt identical to the current one, don't insert a new row.

The assessments table's `prompt` and `prompt_hash` columns record which
prompt was used for that specific assessment. The `prompts` table is the
ordered history of prompts registered for the key, independent of
whether an assessment was triggered.

#### 3.3.1 Whole-history prompt dedup

`recordPrompt` uses `INSERT … ON CONFLICT (key, prompt_hash) DO NOTHING`
(backed by a unique index on `(key, prompt_hash)`). This is intentional:
the prompts table is a deduplicated vocabulary of distinct question
wordings, not a log of every time the same question was asked. Inserting
the same prompt text a second time is a no-op that returns quietly.

The consequence is that re-running the **same stored prompt verbatim**
each cycle is not meaningfully fresh: `recordPrompt` skips re-inserting the
duplicate prompt (whole-history dedup above), and the prompt itself carries
no signal that time has passed, so the model has no basis to revise its
answer. (`insertAssessment` does not dedup, so a row would still be
written — it would just be a redundant, non-time-aware duplicate.)

The scheduler achieves per-cycle freshness by appending a **freshness
suffix** to the stored prompt before passing it to `assessor.assess` (see
§5.1). The suffix includes the current ISO timestamp, which makes the
composite prompt text — and therefore its SHA-256 hash — unique per
refresh cycle. A distinct hash means `recordPrompt` inserts a new row and
`insertAssessment` records a new, time-aware assessment. The stored prompt
in the `prompts` table is never mutated; only the ephemeral composite
string passed to `assess` changes.

---

## 4. Resolution

The picker is the read-time function that turns an assessment history
into a single value with confidence.

### 4.1 The picker

Given the assessment history for a key, the caller's confidence
threshold, and the key's halflife:

1. Sort assessments by `assessed_at` descending (newest first).
2. Walk the list. For each assessment:
   - If `is_outlier = true`, skip.
   - Compute `decayed = decay(confidence, halflife_hours, hours_since_assessed_at)`.
   - If `decayed >= threshold`, **return** this assessment's `value`,
     its decayed confidence, and its `assessed_at`.
3. If nothing meets the threshold, return null.

That is the entire resolution algorithm. There is no per-key strategy,
no snapshot, and no aggregation (no weighted average, no majority
vote). Callers that want aggregation read `GET /api/lookup/:key/history`
and combine themselves.

This avoids cache-coherency between writes and a stored "resolved"
snapshot: the picker recomputes from `assessments` on every read.
Indexes on `(key, assessed_at DESC)` keep this cheap (§3.2).

### 4.2 Confidence decay

If a key has `halflife_hours` set, each assessment's confidence decays
over time:

```
decayed = raw_confidence * 0.5^(hours_since_assessment / halflife_hours)
```

| Halflife | 1 day later | 1 week later | 1 month later |
|----------|-------------|--------------|---------------|
| 24h | 50% | ~1% | ~0% |
| 168h (1w) | 91% | 50% | 6% |
| 720h (1mo) | 98% | 86% | 50% |
| null | 100% | 100% | 100% |

If `halflife_hours` is null, no decay is applied — the raw confidence
of the most recent non-outlier assessment is returned as-is.

### 4.3 Outlier filtering

Outliers are skipped during the walk. An assessment is auto-flagged as
an outlier at insert time if it is a numeric value more than 3 standard
deviations from the running mean of prior non-outlier assessments for
that key. Operators can also flag manually via
`PATCH /api/lookup/:key/assessments/:id`.

---

## 5. Refresh

Keys with `refresh_interval_hours` set are periodically re-assessed.

### 5.1 Scheduler

A background loop (controlled by `LOOKUP_SCHEDULER_ENABLED`), runs
every `LOOKUP_SCHEDULER_INTERVAL_MS`:

1. Find keys where `next_refresh_at <= now()` **and
   `refresh_interval_hours IS NOT NULL`**, up to batch size.
   Keys whose interval is null are never selected even if
   `next_refresh_at` carries a stale value (see §3.1.2).
2. For each, look up the most recent prompt from `prompts`. Skip keys
   with no prompt history (they can't be LLM-assessed).
3. Build a **refresh prompt** by appending a freshness suffix to the
   stored prompt:
   ```
   <stored prompt>\n\nLast checked <ISO timestamp>.
   ```
   where the ISO timestamp is the tick's `now` value (the same `Date`
   used for the `next_refresh_at <= now()` comparison). The suffix
   makes the composite prompt text — and thus its SHA-256 hash — unique
   per refresh cycle so that `recordPrompt` inserts a new vocabulary
   entry and `insertAssessment` records a fresh, time-aware assessment
   (see §3.3.1). The stored prompt in the `prompts` table is never
   mutated; the freshness suffix is ephemeral, computed only at dispatch
   time.
4. Submit an LLM assessment using the refresh prompt.
5. On success, set `next_refresh_at = now() + refresh_interval_hours`.
6. On failure (3 retries), log and skip until next cycle.

### 5.2 Cost ceiling

Each assessment is capped at `LOOKUP_MAX_ASSESSMENT_COST_USD`. The
scheduler skips a key and logs a warning if the assessment it triggered
exceeds this limit (checked post-call). This prevents a runaway prompt
from draining the budget across many keys.

> **Status: deferred — pre-flight cost estimation.** The spec originally
> described estimating cost from prompt length before dispatching. The
> current source checks cost post-call and skips the key on overage.
> Pre-flight estimation requires token-count prediction logic; deferred
> to a later iteration.

### 5.3 Demand-driven refresh

Most keys won't have a refresh interval. Instead they refresh on demand:
a caller does `GET /api/lookup/:key?confidence=0.8&prompt=...` and if
the current confidence has decayed below 0.8, a new assessment is
triggered right then. This is the cheapest model — you only pay for
assessments when someone actually needs the value.

---

## 6. Configuration

All env vars are read from `process.env` by `service.ts` directly at
startup. `config.ts` is a thin bootstrap shim that (a) loads `.env.local`
in non-production, (b) fail-fast validates `DATABASE_URL` and
`ELOQUENT_API_KEY` at import time, and (c) exposes `PORT` as the sole
parsed value (`config.PORT`) consumed by `index.ts`. Every other variable
below is parsed by `service.ts`.

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | yes | — | Postgres connection (`lookup` role). Validated at boot by `config.ts`. |
| `ELOQUENT_API_KEY` | yes | — | Master key for admin routes. Validated at boot by `config.ts`. |
| `PORT` | no | `3000` | HTTP listen port. Parsed by `config.ts`; consumed by `index.ts`. |
| `JOBS_BASE_URL` | no | — | Origin of the jobs service for LLM calls. Required when LLM assessment is needed; omit to disable the assessment pipeline (routes/assess returns 503). Accepts the deprecated `COMPLETE_BASE_URL` as a fallback (logged at warn level) during the compat window. Parsed by `service.ts`. |
| `JOBS_API_KEY` | no | — | Bearer token for the jobs service. Required alongside `JOBS_BASE_URL`. Accepts `COMPLETE_API_KEY` as a fallback (logged at warn level). Parsed by `service.ts`. |
| `JOBS_SPECIALIST_ID` | no | — | Specialist UUID stamped on every chat-completions call. Accepts `COMPLETE_SPECIALIST_ID` as a fallback (logged at warn level). Parsed by `service.ts`. |
| `APP_BASE_URL` | no | `http://localhost:<PORT>` | Public origin used for web mounts. Parsed by `service.ts`. |
| `LOOKUP_SCHEDULER_ENABLED` | no | `true` | Enable/disable background refresh (`!== "false"` semantics). Parsed by `service.ts`. |
| `LOOKUP_SCHEDULER_INTERVAL_MS` | no | `60000` | Scheduler tick interval. Parsed by `service.ts`. |
| `LOOKUP_SCHEDULER_BATCH_SIZE` | no | `10` | Keys per tick. Parsed by `service.ts`. |
| `LOOKUP_MAX_ASSESSMENT_COST_USD` | no | `0.50` | Per-assessment cost ceiling. Documented for ops; read at the assessor layer. |
| `LOOKUP_DEFAULT_MODEL` | no | `claude-sonnet-4` | Default model for assessments. Parsed by `service.ts`. |
| `ACCOUNT_BASE_URL` | no | — | Account service origin. Required for touchLastUsed (§7.2). Parsed by `service.ts`. |
| `ACCOUNT_API_KEY` | no | — | Bearer token for account service. Required for touchLastUsed (§7.2). Parsed by `service.ts`. |
| `ACCOUNT_INTERNAL_SECRET` | no | — | HMAC secret for account internal gate (§7.2). Reserved for future use. Parsed by `service.ts`. |

---

## 7. Authentication

Auth is provided by the shared `eloquentsurfaces/auth` module
(`lib/surfaces/spec/auth.md`). Lookup is a bearer-only service: no
OIDC, no web gate, no sessions.

### 7.1 Module wiring

- **Validator:** `createKeyValidator({ db, schema: "account", masterKey })`.
  Bearer path executes one LEFT JOIN (not INNER) against
  `account.api_keys k LEFT JOIN account.specialists s …` so service
  keys (`specialist_id IS NULL`) validate (auth.md §9 change 1).
- **Middleware:** `createAuthMiddleware(validator)` on `"/api/*"`.
  Sets `eqAuth` in the Hono context. `getAuth(c)` is the only
  sanctioned read; the legacy per-service keys (`specialistId`,
  `isOwner`, `isMaster`) are retired on adoption.
- **Auth failure bodies** collapse to two shapes (auth.md §9 change 2):
  - No / malformed header → `{ "error": "Authentication required" }` 401
  - Bad or revoked token → `{ "error": "Invalid or revoked API key" }` 401
- **Non-`eqk-` tokens** are rejected without a DB query (auth.md §9
  change 3).
- **`requireMaster`** gate reads `getAuth(c)?.isMaster` — rebuilt to
  use the shared accessor, not the legacy `c.get("isMaster")`.

### 7.2 last_used_at (touchLastUsed)

Lookup has no account client today. An `AccountClient`
(touch-only, bearer layer only) is constructed **only when both
`ACCOUNT_BASE_URL` and `ACCOUNT_API_KEY` are present in env**;
otherwise `onValidKey` is omitted and `last_used_at` is not updated.
`ACCOUNT_INTERNAL_SECRET` is accepted (optional) for future gated
endpoint use. All three are new optional config entries.

> **Status: deferred — full AccountClient.** The full 19-endpoint
> AccountClient capability (provision, meter, etc.) is not needed
> today. Only `touchLastUsed` is wired when the env vars are present.
> Complete the wiring (docker-compose, Dockerfile env) as a follow-up.

### 7.3 Route-level auth requirements

- **Read** (`GET /api/lookup/:key`, `GET /api/lookup/:key/history`,
  `GET /api/lookup/:key/prompts`, `GET /api/lookup`):
  any valid bearer token.
- **Write** (`POST /api/lookup/:key`, `POST /api/lookup/:key/assess`,
  `PATCH /api/lookup/:key`, `PATCH /api/lookup/:key/assessments/:id`,
  `DELETE /api/lookup/:key`): master key only in v1. Future versions
  may support per-key ACLs.
- **Admin** (`POST /api/admin/import`, `GET /api/admin/stats`):
  master key only.

The GET path with a prompt may trigger an LLM assessment as a side
effect. This is permitted for any valid bearer — the caller is asking
for a value, not directly manipulating the store.

---

## 8. Full HTTP surface

### 8.1 Read tools

Read tools observe state and have no side effects; sibling services
may import the backing functions and call them in-process against the
shared Postgres (cross-schema grants are SELECT-only, so the database
enforces read-only access).

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | none | Health check. |
| `GET` | `/api/lookup/:key` | read | Resolve a key. Optional `confidence`, `prompt`, `sync` params. |
| `GET` | `/api/lookup/:key/prompts` | read | Prompt history for a key. |
| `GET` | `/api/lookup/:key/history` | read | Assessment history. |
| `GET` | `/api/lookup` | read | List keys with prefix filter. |
| `GET` | `/api/admin/stats` | admin | Aggregate stats (keys, assessments, cost). |

### 8.2 Mutate tools

Mutate tools effect state and are only legitimately reachable through
this service's HTTP boundary (auth, audit); anything outside the
container — including sibling services — must call them over HTTP,
never by import.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/lookup/:key` | write | Write a value directly (manual assessment). |
| `POST` | `/api/lookup/:key/assess` | write | Trigger an LLM assessment. |
| `PATCH` | `/api/lookup/:key` | write | Update key metadata (halflife, refresh interval). |
| `PATCH` | `/api/lookup/:key/assessments/:id` | write | Flag/unflag outlier. |
| `DELETE` | `/api/lookup/:key` | write | Delete key, all assessments, and all prompts. |
| `POST` | `/api/admin/import` | admin | Bulk import keys and assessments. |

---

## 9. ServiceProfile

```ts
const lookupServiceProfile: ServiceProfile = {
  coreClaim: "LLM-driven key-value store with confidence tracking",
  tagline:
    "Look up any value by key. If it's not known, provide a prompt " +
    "and the system figures it out. Confidence decays over time; " +
    "re-assessment keeps values fresh.",
  summary:
    "A key-value store where values are determined by LLM assessment " +
    "and improve over time. Each key has a history of observations " +
    "with confidence scores. Reads walk the history newest-first and " +
    "return the first assessment whose decayed confidence clears the " +
    "caller's threshold. Request a minimum confidence — if nothing " +
    "meets it, you get null.",
  useWhen: [
    "You need a value that is uncertain or changes over time.",
    "You want to know something and have a prompt for how to figure it out.",
    "You need to track how confident you are in a piece of knowledge.",
    "You want to memoize LLM observations with decay.",
  ],
  doNotUseWhen: [
    "You need to store operational data with a single authoritative value.",
    "You need a cache with TTL semantics.",
    "You need vector similarity search.",
    "You need to run inference directly (use jobs).",
  ],
  inputs: [
    "A key (any string, often a hash).",
    "A prompt describing how to determine the value.",
    "A confidence threshold.",
    "Optional max_age duration to force a refresh.",
  ],
  outputs: [
    "A value with a confidence score, or null.",
    "Full assessment history with provenance.",
  ],
  decisionRule:
    "Choose lookup when you need a value that benefits from LLM " +
    "assessment, may change over time, and should carry a confidence " +
    "score. Think of it as memoized LLM inference with decay.",
  endpoint: "GET /api/lookup/:key",
};
```

---

## 10. Surfaces

Standard `eloquentsurfaces` integration. Agent console at `/`, API at
`/api/*`, human dashboard at `/app`.

The human dashboard shows: key browser, assessment timelines per key,
confidence decay curves, cost-per-key breakdowns, stale key alerts,
and a live assessment trigger for ad-hoc lookups.

`mountLookupWeb` passes `resolvePrincipal: principalFromAuth` (from
`eloquentsurfaces/auth §7`) so `surface_activation` telemetry events
carry the authenticated user id. The anonymous stub is retired.

---

## 11. Relationship to ads

The ads spec (§2, §3) defines channels with static columns like
`benchmark_cpc`, `audience_size_estimate`, and score columns. With
lookup, each of those becomes a key:

```
GET /api/lookup/ads:google_ads_search:benchmark_cpc?confidence=0.6&prompt=What+is+the+current+avg+CPC+for+Google+Ads+search+in+2026
```

The ads service keeps its operational tables (campaigns, creatives,
spend, listings) and reads evolving knowledge from lookup. At bootstrap,
the static benchmarks from the ads spec are imported as initial
assessments. The refresh mechanism (or demand-driven re-assessment)
keeps them current.

But lookup is not specific to ads. Any service that needs a value it's
not sure about, that might change, or that benefits from multiple
observations can use it. A model's context window size. Whether a
competitor's API is still online. The current price of an LLM per
million tokens. The answer to an arbitrary question.

---

## 12. Implementation status

Items 1–7 are complete. Item 8 (Docker/Caddy) is pending infra wiring.

1. ~~Database schema (keys, assessments, prompts).~~ Done — `schema.ts`, `db/bootstrap.sql`.
2. ~~Resolution engine (pure functions — §4).~~ Done — `resolution.ts`.
3. ~~ServiceModule + read/write routes.~~ Done — `app.ts`, `service.ts`, `routes/`.
4. ~~Assessment pipeline (prompt → complete → parse → record).~~ Done — `lib/assess.ts`.
5. ~~Refresh scheduler.~~ Done — `lib/scheduler.ts`.
6. ~~Admin routes (import, batch resolve, stats).~~ Done — `routes/admin.ts`.
7. ~~Web surfaces.~~ Done — `web/mount.ts` + `web/profile.ts`.
8. Docker/Caddy (`ELOQUENT_SERVICE=lookup`, `lookup.eloquentanalytics.com`).

> **Status: deferred — §8 Docker/Caddy wiring.** Compose, Dockerfile,
> Caddyfile, and DNS entries are not yet in place. Account env vars
> (ACCOUNT_BASE_URL, ACCOUNT_API_KEY) for touchLastUsed also belong
> in the compose follow-up.

---

## 13. References

- `lib/jobs/spec/SPEC.md` — inference API (used for LLM assessments).
- `lib/ads/spec/SPEC.md` — example consumer; evolving-knowledge columns.
- `lib/models/spec/SPEC.md` — ServiceModule pattern, auth pattern.
- `dev/SERVICE_ACTIVATION.md` — ServiceModule contract.
- `db/bootstrap.sql` — schema provisioning.
