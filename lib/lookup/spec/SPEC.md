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
how confident it was, what it cost, and its reasoning. The resolved
value at any moment is an interpretation of that full history, not just
the latest write.

The key is usually a hash but can be any string. The value is always
text (the caller interprets it). The prompt tells the system how to
figure out the value if it doesn't know yet or if confidence has decayed
below the requested threshold.

### 1.1 What it owns

- **Keys and their assessment histories** in Postgres.
- **A resolution engine** that turns a sequence of noisy observations
  into a single value with confidence.
- **A refresh mechanism** that re-assesses keys whose confidence has
  decayed.

### 1.2 What it does NOT own

- **Inference dispatch.** It calls `complete` when it needs an LLM.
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
tracks cumulative cost per key. A caller can also just write a value
directly (manual assessment) at zero LLM cost.

### 1.4 Non-goals

- **Not a cache.** Values have provenance and history, not just a TTL.
- **Not a vector store.** Keys are exact-match strings, not embeddings.
- **Not a knowledge graph.** No relationships between keys.
- **Not a database.** No schemas, no joins, no transactions across keys.

---

## 2. Interface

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
  "resolved_at": "2026-06-01T12:00:00Z",
  "assessment_count": 5,
  "cost_usd": 0.003
}
```

Or, if confidence is below the threshold (or no assessments exist and no
prompt was provided):

```json
{
  "key": "abc123",
  "value": null,
  "confidence": 0.0,
  "resolved_at": null,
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
2. Resolved confidence is below the requested `confidence` threshold.
3. The most recent assessment is older than `max_age`.

If none of those are true, the existing resolved value is returned
immediately — no wasted tokens. If a new prompt was provided it is
still saved to the prompt history for future use even when no
assessment is triggered.

**Typical call pattern:**

```
GET /api/lookup/ads:google_ads:cpc?confidence=0.6&max_age=24h
```

"Give me the value if you're at least 60% confident, and make sure
you've checked in the last 24 hours." This is the common case. The
caller doesn't need to provide a prompt every time — the system
remembers how to figure it out from the prompt history.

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
      "tokens": 1420,
      "cost_usd": 0.004,
      "assessed_at": "2026-06-01T12:00:00Z"
    },
    {
      "id": "...",
      "value": "9.10",
      "confidence": 0.70,
      "source": "llm",
      "model": "gpt-4o",
      "reasoning": "Industry average CPC for SaaS keywords...",
      "tokens": 980,
      "cost_usd": 0.002,
      "assessed_at": "2026-05-15T08:00:00Z"
    }
  ]
}
```

### 2.6 Delete: `DELETE /api/lookup/:key`

Removes a key and all its assessments and prompts. Hard delete.

### 2.7 List: `GET /api/lookup`

List keys. Primarily for admin/debugging.

**Query parameters:** `prefix` (filter keys by prefix), `stale`
(boolean, filter to keys needing refresh), `limit`, `offset`.

---

## 3. Database

The service owns the `lookup` schema.

### 3.1 Table: `keys`

| Column | Type | Constraints |
|--------|------|-------------|
| `key` | `text` | PRIMARY KEY |
| `resolved_value` | `text` | nullable — current best value |
| `resolved_confidence` | `numeric` | NOT NULL, default `0` |
| `resolved_at` | `timestamptz` | nullable |
| `assessment_count` | `integer` | NOT NULL, default `0` |
| `total_cost_usd` | `numeric` | NOT NULL, default `0` — cumulative cost of all assessments |
| `halflife_hours` | `integer` | nullable — confidence decay rate. If set, confidence decays exponentially over time. If null, no decay. |
| `resolution_strategy` | `text` | NOT NULL, default `'latest_confident'` — how to interpret the assessment history |
| `last_assessed_at` | `timestamptz` | nullable |
| `next_refresh_at` | `timestamptz` | nullable — when to next re-assess |
| `refresh_interval_hours` | `integer` | nullable — auto-refresh cadence. Null means manual only. |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `keys_stale` on `(next_refresh_at)` WHERE `next_refresh_at IS NOT NULL`.
- `keys_prefix` on `(key text_pattern_ops)` — supports prefix queries.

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

---

## 4. Resolution

When a key is read, the service resolves its value from the assessment
history. Resolution is also triggered whenever a new assessment is
recorded.

### 4.1 Confidence decay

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

### 4.2 Resolution strategies

Each key has a `resolution_strategy` that determines how assessments
are combined:

**`latest_confident`** (default) — Return the most recent assessment
whose decayed confidence meets the caller's threshold. Simple, works for
most cases.

**`weighted_average`** — For numeric values. Compute the weighted
average of all non-outlier assessments, weighted by decayed confidence.
Confidence of the result is the max individual decayed confidence.

**`majority_vote`** — Group assessments by value. The group with the
highest total decayed confidence wins. Good for categorical or boolean
values where multiple models should agree.

**`highest_confidence`** — Return whichever assessment (at any point in
time) has the highest decayed confidence right now. Ignores recency
except through decay.

**`manual_override`** — Only consider manual assessments. LLM
assessments are ignored entirely. For values where human judgment is
authoritative.

### 4.3 Outlier filtering

Before applying any strategy, assessments flagged `is_outlier = true`
are excluded. An assessment is auto-flagged as an outlier if it is a
numeric value more than 3 standard deviations from the running mean of
prior assessments for that key. Operators can also flag manually via
`PATCH /api/lookup/:key/assessments/:id`.

### 4.4 Resolution triggers

Resolution recomputes when:

1. A new assessment is recorded (synchronous).
2. `POST /api/lookup/:key/resolve` is called explicitly (useful after
   changing strategy or flagging outliers).
3. A batch resolve is requested via `POST /api/admin/resolve`.

Resolution does NOT recompute on a timer just because confidence has
decayed. The stored `resolved_confidence` is a snapshot. The decay is
recomputed at read time — when a caller does `GET /api/lookup/:key`,
the service checks whether the *current* decayed confidence still meets
the requested threshold. This avoids continuous background recomputation.

---

## 5. Refresh

Keys with `refresh_interval_hours` set are periodically re-assessed.

### 5.1 Scheduler

A background loop (controlled by `LOOKUP_SCHEDULER_ENABLED`), runs
every `LOOKUP_SCHEDULER_INTERVAL_MS`:

1. Find keys where `next_refresh_at <= now()`, up to batch size.
2. For each, look up the most recent prompt from `prompts`. Skip keys
   with no prompt history (they can't be LLM-assessed).
3. Submit an LLM assessment using that prompt.
4. On success, set `next_refresh_at = now() + refresh_interval_hours`.
5. On failure (3 retries), log and skip until next cycle.

### 5.2 Cost ceiling

Each assessment is capped at `LOOKUP_MAX_ASSESSMENT_COST_USD`. If the
estimated cost (based on prompt length) exceeds this, the refresh is
skipped and logged. This prevents a runaway prompt from draining the
budget.

### 5.3 Demand-driven refresh

Most keys won't have a refresh interval. Instead they refresh on demand:
a caller does `GET /api/lookup/:key?confidence=0.8&prompt=...` and if
the current confidence has decayed below 0.8, a new assessment is
triggered right then. This is the cheapest model — you only pay for
assessments when someone actually needs the value.

---

## 6. Configuration

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | yes | — | Postgres connection (`lookup` role). |
| `COMPLETE_BASE_URL` | yes | — | Origin of complete for LLM calls. |
| `COMPLETE_API_KEY` | yes | — | Bearer token for complete. |
| `ELOQUENT_API_KEY` | yes | — | Master key for admin routes. |
| `APP_BASE_URL` | no | `http://localhost:3000` | Public origin. |
| `PORT` | no | `3000` | HTTP listen port. |
| `LOOKUP_SCHEDULER_ENABLED` | no | `true` | Enable/disable background refresh. |
| `LOOKUP_SCHEDULER_INTERVAL_MS` | no | `60000` | Scheduler tick interval. |
| `LOOKUP_SCHEDULER_BATCH_SIZE` | no | `10` | Keys per tick. |
| `LOOKUP_MAX_ASSESSMENT_COST_USD` | no | `0.50` | Per-assessment cost ceiling. |
| `LOOKUP_DEFAULT_MODEL` | no | `claude-sonnet-4` | Default model for assessments. |

---

## 7. Authentication

All routes require a bearer token. Same resolution as sibling services:
hash the token, look up in `account.api_keys`, check gates.

- **Read** (`GET /api/lookup/:key`, `GET /api/lookup/:key/history`):
  any valid bearer token.
- **Write** (`POST /api/lookup/:key`, `POST /api/lookup/:key/assess`,
  `DELETE /api/lookup/:key`): master key only in v1. Future versions may
  support per-key ACLs.
- **Admin** (`POST /api/admin/*`): master key only.

The GET path with a prompt is a read that may trigger a write (the
assessment). This is permitted for any valid bearer because the
assessment is a side effect of trying to answer the question — the
caller is asking for a value, not directly manipulating the store.

---

## 8. Full HTTP surface

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | none | Health check. |
| `GET` | `/api/lookup/:key` | read | Resolve a key. Optional `confidence`, `prompt`, `sync` params. |
| `POST` | `/api/lookup/:key` | write | Write a value directly (manual assessment). |
| `POST` | `/api/lookup/:key/assess` | write | Trigger an LLM assessment. |
| `GET` | `/api/lookup/:key/prompts` | read | Prompt history for a key. |
| `GET` | `/api/lookup/:key/history` | read | Assessment history. |
| `POST` | `/api/lookup/:key/resolve` | write | Force re-resolution from history. |
| `PATCH` | `/api/lookup/:key` | write | Update key metadata (halflife, strategy, refresh interval). |
| `PATCH` | `/api/lookup/:key/assessments/:id` | write | Flag/unflag outlier. |
| `DELETE` | `/api/lookup/:key` | write | Delete key, all assessments, and all prompts. |
| `GET` | `/api/lookup` | read | List keys with prefix filter. |
| `POST` | `/api/admin/import` | admin | Bulk import keys and assessments. |
| `POST` | `/api/admin/resolve` | admin | Batch re-resolve. |
| `GET` | `/api/admin/stats` | admin | Aggregate stats (keys, assessments, cost). |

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
    "with confidence scores. The resolved value is an interpretation " +
    "of that history. Request a minimum confidence threshold — if " +
    "nothing meets it, you get null.",
  useWhen: [
    "You need a value that is uncertain or changes over time.",
    "You want to know something and have a prompt for how to figure it out.",
    "You need to track how confident you are in a piece of knowledge.",
    "You want multiple LLM observations aggregated into a single answer.",
  ],
  doNotUseWhen: [
    "You need to store operational data with a single authoritative value.",
    "You need a cache with TTL semantics.",
    "You need vector similarity search.",
    "You need to run inference directly (use complete).",
  ],
  inputs: [
    "A key (any string, often a hash).",
    "A prompt describing how to determine the value.",
    "A confidence threshold.",
  ],
  outputs: [
    "A value with a confidence score, or null.",
    "Assessment history with full provenance.",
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

No implementation exists yet. Build sequence:

1. Database schema (keys, assessments, prompts).
2. Resolution engine (pure functions — §4).
3. ServiceModule + read/write routes.
4. Assessment pipeline (prompt → complete → parse → record).
5. Refresh scheduler.
6. Admin routes (import, batch resolve, stats).
7. Web surfaces.
8. Docker/Caddy (`ELOQUENT_SERVICE=lookup`, `lookup.eloquentanalytics.com`).

---

## 13. References

- `lib/complete/spec/SPEC.md` — inference API (used for LLM assessments).
- `lib/ads/spec/SPEC.md` — example consumer; evolving-knowledge columns.
- `lib/models/spec/SPEC.md` — ServiceModule pattern, auth pattern.
- `dev/SERVICE_ACTIVATION.md` — ServiceModule contract.
- `db/bootstrap.sql` — schema provisioning.
