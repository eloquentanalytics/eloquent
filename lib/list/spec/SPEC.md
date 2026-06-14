# List Library Specification

Language-neutral specification for the `list` library in the Eloquent monorepo.
This document describes what the library *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

List is a curated collection of things where the curation is done by LLMs and
gets better over time. The interface is:

```
GET /api/list/:slug
```

You get back the current members of the list with their provenance. That's
the whole read path.

Under the hood, each list is governed by four user-written prompts that
together form its **policy**:

1. **Definition** — "This is a list of X." What kind of thing belongs.
2. **Discovery** — "Here is how you find Xs." Where and how to look for
   candidates.
3. **Dedup** — "Here is how you compare an X on the list with another X."
   How to decide whether a candidate is already on the list.
4. **Removal** — "Here is how you know to remove an X." Staleness or
   disqualification criteria.

Every operation on the list — finding candidates, judging them, deciding
they are duplicates, dropping stale members — is a call to `jobs` or
`polls` driven by one of these four prompts. The user iterates on the list
by accepting or rejecting candidates; the accept/reject history is fed back
into the prompts as paired positive/negative few-shot examples on the next
run. The system learns the user's taste without ever rewriting the user's
own prose.

A **collection of LLMs** votes on every candidate via the `polls` service.
A candidate is only auto-promoted to the list when a supermajority of
judges agree. Anything short of unanimous lands in a review queue for the
user to disposition.

The slug is a short URL-safe identifier (e.g. `competitors`, `ai-papers`,
`portfolio-cos`). The members are arbitrary text rows with structured
provenance (source URL, discovery model, judge votes). The user owns the
meaning; list owns the maintenance.

### 1.1 What it owns

- **Lists, their policy prompts, and their member histories** in Postgres.
- **A discovery → dedup → judge pipeline** that runs on demand
  (`POST /api/list/:slug/refresh`) or on a schedule.
- **A consensus voting mechanism** that aggregates `polls` votes into an
  accept/reject/escalate decision per candidate.
- **A prompt iteration mechanism** that appends accepted and rejected
  candidates to each list's few-shot example store, where they are
  interpolated into the four prompts on the next run.
- **A removal sweep** that periodically re-checks confirmed members
  against the removal prompt and drops the ones the LLMs agree are stale.

### 1.2 What it does NOT own

- **Inference dispatch.** It calls `jobs` for single-model work and
  `polls` for multi-model votes. It never talks to a provider directly.
- **Agent orchestration framework.** The discovery → dedup → judge loop
  is plain orchestration code inside this service. It does not depend on
  `lib/agents` and does not present an agent runtime.
- **Identity or billing.** Account.
- **Domain semantics.** List doesn't know what a "competitor" or a "paper"
  is. The four policy prompts encode that. The caller owns the meaning.
- **Vector storage or semantic search.** Dedup is LLM-driven, not
  embedding-driven (see §4.2).
- **General database.** Members are text rows with provenance, not joins
  across other tables.

### 1.3 The LLM cost principle

Every refresh costs tokens — typically dozens to hundreds of `jobs`
calls (discovery, dedup pairs) plus a `polls` fan-out per surviving
candidate. The service records the per-model token counts (input/output)
behind those calls — per candidate (`candidates.input_tokens` /
`output_tokens` / `discovered_by_model`) and per judge vote — so cost can
be triangulated later. The USD figure itself is deferred: `cost_usd`
stays `0` until a token→USD price table exists (§6.3), so cumulative-cost
tracking is currently tokens-only. A caller can also add or remove members
directly at zero LLM cost through the manual write routes.

### 1.4 Non-goals

- **Not an agent framework.** `lib/agents` is separate. List does not
  expose an agent runtime or a tool-calling loop.
- **Not a CRM.** No accounts, no contacts, no pipelines, no enrichment
  waterfall. Rows are opaque text plus provenance.
- **Not a vector store.** No embedding index. Dedup is LLM-as-judge over
  a small candidate set, gated by a cheap string prefilter.
- **Not a general database.** No schemas defined by the caller, no joins,
  no foreign keys reaching out of the `list` schema.
- **Not a search engine.** Discovery is the LLM doing what the discovery
  prompt tells it to. List does not crawl the web or run a query engine.

---

## 2. Interface

### Read tools

The endpoints in this group observe state and have no side effects.
Their backing functions are read tools: sibling services may import
them and call them in-process against the shared Postgres —
cross-schema grants are SELECT-only, so the database itself enforces
read-only access. Subsection numbering is preserved from the
pre-reorganization layout so existing cross-references remain valid.

### 2.1 Read: `GET /api/list/:slug`

The primary interface. Returns the confirmed members of the list.

**Query parameters:**

| Param | Type | Default | Purpose |
|-------|------|---------|---------|
| `status` | `text` | `confirmed` | One of `confirmed`, `pending`, `rejected`, `removed`, `all`. Filters items by status. |
| `limit` | `integer` | `100` | Max rows returned (cap 500). |
| `offset` | `integer` | `0` | Pagination offset. |
| `since` | `text` | — | ISO timestamp; return items added after this time. |

**Response:**

```json
{
  "slug": "ai-coding-startups",
  "title": "AI coding startups",
  "item_count": 42,
  "pending_count": 3,
  "last_refreshed_at": "2026-06-09T14:00:00Z",
  "items": [
    {
      "id": "...",
      "label": "Cursor",
      "status": "confirmed",
      "provenance": {
        "discovered_by": "claude-sonnet-4",
        "source_url": "https://cursor.com",
        "discovery_run_id": "...",
        "judge_votes": {
          "yes": 3,
          "no": 0,
          "models": ["claude-sonnet-4", "gpt-4o", "gemini-2-flash"]
        }
      },
      "confirmed_at": "2026-06-01T12:00:00Z"
    }
  ]
}
```

If the list does not exist, the response is `404` with `{"error": "list not found"}`.

### 2.6 List runs: `GET /api/list/:slug/runs`

The history of refresh runs. Each row records what discovery surfaced,
how dedup collapsed it, what the judges voted, and what it cost.

**Query parameters:** `limit` (default 20, max 100), `offset`.

**Response:**

```json
{
  "slug": "ai-coding-startups",
  "runs": [
    {
      "id": "...",
      "trigger": "manual",
      "started_at": "2026-06-09T14:00:00Z",
      "completed_at": "2026-06-09T14:02:14Z",
      "discovered": 18,
      "deduped": 11,
      "judged_accepted": 4,
      "judged_pending": 2,
      "judged_rejected": 5,
      "removed": 1,
      "cost_usd": 0.42
    }
  ]
}
```

### 2.7 Single run detail: `GET /api/list/:slug/runs/:run_id`

Returns the run summary plus every candidate it touched, with the per-model
vote breakdown.

### 2.8 Prompt history: `GET /api/list/:slug/prompts`

Returns the prompt revision history (§3.5), newest first, grouped by
prompt kind (`definition`, `discovery`, `dedup`, `removal`).

### 2.10 List lists: `GET /api/list`

List all lists. Primarily for admin/dashboard use.

**Query parameters:** `limit`, `offset`.

### Mutate tools

The endpoints in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 2.2 Create: `POST /api/list`

Create a new list with its four policy prompts.

**Body:**

```json
{
  "slug": "ai-coding-startups",
  "title": "AI coding startups",
  "definition": "A list of independent companies whose primary product is an LLM-driven IDE, code completion tool, or coding agent.",
  "discovery": "Search for recent news, YC batch announcements, and Product Hunt launches mentioning AI coding tools. Return up to 20 candidate companies per run.",
  "dedup": "Two entries refer to the same company if either the legal entity name or the primary product domain match. Treat acquisitions as the same company if the product is still shipping under the original brand.",
  "removal": "Remove a company if its product has shut down, been deprecated, or rolled into a parent company without its own brand. Remove if the website has been offline for more than 30 days."
}
```

Returns the created list. Slug must be unique, lowercase, URL-safe.

### 2.3 Update prompts: `PATCH /api/list/:slug/prompts`

Update one or more of the four policy prompts. Each update is recorded as
a new row in `prompt_revisions` (§3.5) — old prompts are never
overwritten.

**Body:**

```json
{
  "definition": "A list of independent companies whose primary product is an LLM-driven IDE, code completion tool, coding agent, or code review bot.",
  "removal": "Remove a company if its product has shut down OR if it has been acquired and the brand has been retired."
}
```

Any field that is present is treated as the new active value for that
prompt; absent fields are unchanged. Returns the updated list with the
active prompt set.

### 2.4 Refresh: `POST /api/list/:slug/refresh`

The "Check again" button. Kicks off a discovery → dedup → judge pass.

> **When the pipeline is unconfigured** (i.e., `JOBS_BASE_URL`, `JOBS_API_KEY`,
> or `JOBS_SPECIALIST_ID` is absent), this endpoint returns **503**
> `{"error":"Refresh pipeline not configured"}`. All read endpoints (`GET
> /api/list/*`) continue to function normally.

**Body:**

```json
{
  "sync": false,
  "include_removal_sweep": true,
  "max_candidates": 20
}
```

All fields optional. `sync=true` blocks until the run completes and
returns the full result; `sync=false` (the default) creates the `runs`
row first, returns its `run_id` **synchronously** — before the discovery
→ dedup → judge work runs — and then performs that work asynchronously.
The returned `run_id` is therefore immediately pollable: a `GET
/api/list/:slug/runs/:run_id` issued right after the response resolves
the run (it will read `completed_at: null` until the async work
finishes). `include_removal_sweep` also re-checks existing confirmed
members against the removal prompt in the same run. `max_candidates`
caps how many candidates the discovery step is permitted to surface
(default `20`, max `100`).

**Response (sync):**

```json
{
  "run_id": "...",
  "started_at": "2026-06-09T14:00:00Z",
  "completed_at": "2026-06-09T14:02:14Z",
  "discovered": 18,
  "deduped": 11,
  "judged_accepted": 4,
  "judged_pending": 2,
  "judged_rejected": 5,
  "removed": 1,
  "cost_usd": 0.42
}
```

`started_at` is the ISO-8601 timestamp when the run began (captured at the top of the
run's execution, before any work). This is a real, non-null value in the sync response;
the pipeline records the actual moment execution started.

**Response (async):**

```json
{
  "run_id": "...",
  "status": "queued"
}
```

`run_id` is a real, persisted run id (never `null`). Poll `GET
/api/list/:slug/runs/:run_id` for status.

### 2.5 Disposition a candidate: `POST /api/list/:slug/items/:id/decision`

The user accepts or rejects a candidate in the pending queue. This is
the **feedback signal** that drives prompt iteration (§5).

**Body:**

```json
{
  "decision": "accept",
  "reason": "Yes, ships an autonomous coding agent."
}
```

`decision` is one of `accept`, `reject`, `remove`. `reason` is optional
but recommended — it becomes the rationale stored alongside the
positive/negative example. `remove` is for moving a previously confirmed
item back out of the list.

On `accept`: status becomes `confirmed`, a row lands in
`feedback_events` with `verdict='positive'`, and the item is appended to
the list's positive few-shot example store.

On `reject`: status becomes `rejected`, a row lands in `feedback_events`
with `verdict='negative'`, and the item is appended to the negative
few-shot example store.

On `remove`: status becomes `removed`, a `feedback_events` row records
the removal, and the item is appended to the negative store with a note
that it was previously confirmed.

### 2.9 Delete: `DELETE /api/list/:slug`

Removes a list and all its items, candidates, runs, prompt revisions,
and feedback. Hard delete.


---

## 3. Database

The service owns the `list` schema.

### 3.1 Table: `lists`

One row per list. Holds the slug, title, the **active** prompt ids (a
pointer into `prompt_revisions`), and denormalized counters. Like
lookup's `keys`, this table does NOT hold a snapshot of the list's
members — members live in `items` (§3.2) and are queried directly.

| Column | Type | Constraints |
|--------|------|-------------|
| `slug` | `text` | PRIMARY KEY |
| `title` | `text` | NOT NULL |
| `active_definition_id` | `uuid` | nullable, FK → `prompt_revisions(id)` |
| `active_discovery_id` | `uuid` | nullable, FK → `prompt_revisions(id)` |
| `active_dedup_id` | `uuid` | nullable, FK → `prompt_revisions(id)` |
| `active_removal_id` | `uuid` | nullable, FK → `prompt_revisions(id)` |
| `confirmed_count` | `integer` | NOT NULL, default `0` |
| `pending_count` | `integer` | NOT NULL, default `0` |
| `rejected_count` | `integer` | NOT NULL, default `0` |
| `total_cost_usd` | `numeric` | NOT NULL, default `0` |
| `last_refreshed_at` | `timestamptz` | nullable |
| `next_refresh_at` | `timestamptz` | nullable |
| `refresh_interval_hours` | `integer` | nullable — auto-refresh cadence. Null means manual only. |
| `removal_interval_hours` | `integer` | nullable — how often the removal sweep runs against confirmed members. |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `lists_stale` on `(next_refresh_at)` WHERE `next_refresh_at IS NOT NULL`.

The counters are maintained in the same transaction as the
item/candidate insert that changes them. They exist to keep
`GET /api/list` and dashboard renders cheap.

### 3.2 Table: `items`

Append-only. The history of every item that has ever been on the list,
with provenance. Status transitions create new rows; the latest row per
canonical_id is the current state.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `slug` | `text` | NOT NULL, FK → `lists(slug)` ON DELETE CASCADE |
| `canonical_id` | `uuid` | NOT NULL — stable id across status transitions. New canonical id per genuinely new entity. |
| `label` | `text` | NOT NULL — short human-readable name |
| `body` | `text` | nullable — longer description, if any |
| `source_url` | `text` | nullable — where discovery found it |
| `status` | `text` | NOT NULL, CHECK in `('confirmed', 'pending', 'rejected', 'removed', 'duplicate')` |
| `discovered_by_model` | `text` | nullable — model that surfaced it |
| `discovery_run_id` | `uuid` | nullable, FK → `runs(id)` |
| `duplicate_of` | `uuid` | nullable — points to the `canonical_id` of the kept entity |
| `last_checked_at` | `timestamptz` | nullable — set to `now()` each time the removal sweep examines this row; `NULL` for never-swept items |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `items_slug_status` on `(slug, status, created_at DESC)` — the primary
  query path for the read endpoint.
- `items_canonical` on `(canonical_id, created_at DESC)` — newest row per
  entity, for status resolution.
- `items_run` on `(discovery_run_id)` — drill from a run to its items.
- `items_sweep` on `(slug, status, last_checked_at ASC NULLS FIRST)` WHERE
  `status = 'confirmed'` — partial index for the removal sweep ordering.

#### 3.2.1 Query contract: canonical-latest semantics

Every read that answers "what items are on the list with status X?" MUST
first reduce the `items` table to one row per `canonical_id` (the newest
row, ordered by `created_at DESC` then `id DESC` as tiebreaker), then
apply the status filter on that reduced set.

A query of the form `WHERE slug = $1 AND status = $2` without this
reduction is incorrect: after a `pending → confirmed` transition the old
`pending` row persists in the table and will falsely appear as a pending
item for that `canonical_id` even though the entity's current state is
`confirmed`.

The correct pattern (using `DISTINCT ON`):

```sql
SELECT * FROM (
  SELECT DISTINCT ON (canonical_id) *
    FROM items
   WHERE slug = $1
   ORDER BY canonical_id, created_at DESC, id DESC
) latest
 WHERE status = $2    -- applied after reduction
 ORDER BY created_at DESC
 LIMIT $3 OFFSET $4
```

When `status = 'all'`, omit the `WHERE status = $2` filter on the outer
query; the inner `DISTINCT ON` reduction still applies.

The memory store uses `newestPerCanonicalForSlug()` for the same purpose.
Both stores must produce semantically identical results.

#### 3.2.2 Addressed-row read in the decision handler

`POST /api/list/:slug/items/:id/decision` (§2.5) receives an item `id`
that the caller obtained from a prior `GET /api/list/:slug` response.
When the handler reads `store.getItem(slug, id)` it reads the **specific
addressed row** — not the canonical-latest.

This is correct for the `remove` decision: `wasConfirmed` checks whether
the row the user is acting on has `status = 'confirmed'`. Because
`GET /api/list/:slug` returns only canonical-latest rows (§3.2.1), the
addressed `id` is always the canonical-latest at the time the user made
their decision. Reading the addressed row is therefore semantically
equivalent to reading the canonical-latest, and is the right approach
because:

1. It preserves the caller's intent — they acted on a specific row.
2. It avoids a TOCTOU window where the canonical-latest might change
   between the GET and the POST.

Implementations must NOT replace `getItem` with a canonical-latest lookup
in this handler. The addressed-row read is load-bearing.

### 3.3 Table: `candidates`

Discovery surfaces candidates here before they are judged. A candidate
either gets promoted to an `item` (and a status), gets marked duplicate,
or stays pending. Append-only.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `slug` | `text` | NOT NULL, FK → `lists(slug)` ON DELETE CASCADE |
| `run_id` | `uuid` | NOT NULL, FK → `runs(id)` ON DELETE CASCADE |
| `label` | `text` | NOT NULL |
| `body` | `text` | nullable |
| `source_url` | `text` | nullable |
| `discovered_by_model` | `text` | NOT NULL |
| `normalized_key` | `text` | NOT NULL — lowercased, punctuation-stripped form of `label`, used for the cheap prefilter (§4.2) |
| `dedup_decision` | `text` | nullable, CHECK in `('unique', 'duplicate', 'ambiguous')` |
| `dedup_matched_item_id` | `uuid` | nullable — which existing item this was matched against |
| `dedup_reasoning` | `text` | nullable — the LLM's compare-and-decide rationale |
| `judge_decision` | `text` | nullable, CHECK in `('accept', 'reject', 'escalate')` |
| `judge_yes_count` | `integer` | NOT NULL, default `0` |
| `judge_no_count` | `integer` | NOT NULL, default `0` |
| `judge_avg_confidence` | `numeric` | nullable |
| `promoted_item_id` | `uuid` | nullable, FK → `items(id)` — set when the candidate became an item |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `candidates_slug_run` on `(slug, run_id)`.
- `candidates_norm` on `(slug, normalized_key)` — supports the prefilter.

### 3.4 Table: `votes`

Per-candidate, per-model votes from a `polls` run. Append-only. One row
per (candidate, model).

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `candidate_id` | `uuid` | NOT NULL, FK → `candidates(id)` ON DELETE CASCADE |
| `model` | `text` | NOT NULL |
| `verdict` | `text` | NOT NULL, CHECK in `('yes', 'no', 'abstain')` |
| `confidence` | `numeric` | NOT NULL, CHECK `>= 0 AND <= 1` |
| `reasoning` | `text` | nullable |
| `input_tokens` | `integer` | NOT NULL, default `0` |
| `output_tokens` | `integer` | NOT NULL, default `0` |
| `cost_usd` | `numeric` | NOT NULL, default `0` |
| `latency_ms` | `integer` | nullable |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `votes_candidate` on `(candidate_id)`.

### 3.5 Table: `prompt_revisions`

Append-only history of the four policy prompts. The active revision per
kind is pointed to by `lists.active_*_id`. Keeping the full history
lets you correlate list quality with prompt changes and roll back a
bad edit by repointing the active id.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `slug` | `text` | NOT NULL, FK → `lists(slug)` ON DELETE CASCADE |
| `kind` | `text` | NOT NULL, CHECK in `('definition', 'discovery', 'dedup', 'removal')` |
| `prompt` | `text` | NOT NULL |
| `prompt_hash` | `text` | NOT NULL — SHA-256 of the prompt text |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `prompt_revisions_slug_kind_time` on `(slug, kind, created_at DESC)`.
- `prompt_revisions_hash` on `(slug, kind, prompt_hash)` — unique, so
  rewriting a prompt to text that already exists in history does not
  create a duplicate row; it repoints `active_*_id` to the existing row.

### 3.6 Table: `feedback_events`

Append-only record of every user disposition (accept, reject, remove).
This is the raw signal that the few-shot example assemblers (§5) read
to build the positive and negative example sets that get interpolated
into the prompts on the next run.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `slug` | `text` | NOT NULL, FK → `lists(slug)` ON DELETE CASCADE |
| `item_id` | `uuid` | NOT NULL, FK → `items(id)` ON DELETE CASCADE |
| `verdict` | `text` | NOT NULL, CHECK in `('positive', 'negative')` |
| `reason` | `text` | nullable — the user's freeform rationale, if provided |
| `previously_confirmed` | `boolean` | NOT NULL, default `false` — true for `remove` decisions on prior confirmed members |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `feedback_events_slug_time` on `(slug, created_at DESC)`.

### 3.7 Table: `runs`

One row per refresh run. Records what was triggered, what it cost, and
the aggregate outcome. Per-candidate detail lives in `candidates` and
`votes`.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `slug` | `text` | NOT NULL, FK → `lists(slug)` ON DELETE CASCADE |
| `trigger` | `text` | NOT NULL, CHECK in `('manual', 'scheduled')` |
| `started_at` | `timestamptz` | NOT NULL, default `<now>` |
| `completed_at` | `timestamptz` | nullable |
| `discovered` | `integer` | NOT NULL, default `0` |
| `deduped` | `integer` | NOT NULL, default `0` |
| `judged_accepted` | `integer` | NOT NULL, default `0` |
| `judged_pending` | `integer` | NOT NULL, default `0` |
| `judged_rejected` | `integer` | NOT NULL, default `0` |
| `removed` | `integer` | NOT NULL, default `0` |
| `cost_usd` | `numeric` | NOT NULL, default `0` |
| `error` | `text` | nullable — terminal error, if any |

Indexes:
- `runs_slug_time` on `(slug, started_at DESC)`.

---

## 4. Discovery and judging

The runtime loop. A refresh run is the composition of four phases:
discover → dedup → judge → record. Each phase is plain orchestration
code calling `jobs` or `polls`.

### 4.1 Discovery

Given the list's active discovery prompt and the current few-shot
example block (§5.1):

1. Compose the discovery prompt:
   `<discovery_prompt>\n\nThings already on the list (do not propose these):\n<top 20 confirmed labels>\n\nThings the user has rejected (do not propose these):\n<top 10 rejected labels with reasons>\n\nReturn up to <max_candidates> candidates as JSON: [{label, body, source_url}].`

   The **"do not propose" block for rejections** is sourced from the
   `candidates` table (not `items`): rows where `judge_decision = 'reject'`,
   ordered newest-first by `created_at`, de-duplicated by `normalized_key`,
   top 10. For each, a representative reason is the `reasoning` text from
   the highest-confidence `verdict='no'` vote in `votes` (empty string if no
   such vote — a `'yes'` vote's reasoning argued *for* the item and must not
   appear in a do-not-propose block). No schema change is needed — the
   reasoning is already persisted by the judge in `votes.reasoning` (§4.3
   step 2).
2. Call `jobs` with `LIST_DISCOVERY_MODEL` (default
   `claude-sonnet-4`). Single inference; not a `polls` call. Discovery
   is generative and benefits from one strong model rather than a
   voting panel.
3. Parse the JSON response. Drop malformed rows. Cap at
   `max_candidates`.
4. For each surviving row, insert a `candidates` row with
   `normalized_key = normalize(label)`.

`normalize` lowercases, strips punctuation, collapses whitespace, and
removes common entity suffixes (`inc`, `ltd`, `llc`, `corp`,
`corporation`). It is deterministic and reusable by the dedup
prefilter.

### 4.2 Dedup

For each candidate, decide whether it is already on the list. The
strategy is a two-step funnel: a cheap normalized-string prefilter
against existing confirmed items, then an LLM compare-and-decide call
on any survivor whose prefilter found a near-match.

**Why this design.** The research consensus is that production dedup
runs a funnel: exact / normalized match first, embedding cosine
second, LLM arbitration third. List skips the embedding tier
deliberately. Lists in this service are small (tens to low thousands
of items) and the user's dedup prompt encodes the only judgment that
matters — "for *this* list, are X and Y the same thing?". An
embedding tier would add infrastructure (vector index, embedding
model dispatch, threshold tuning per list) for a recall gain that
the LLM dedup call already covers at this scale. The dedup prompt
the user wrote in §1 is the right place for nuance; the LLM call is
the right place to apply it.

Concretely, per candidate:

1. Look up confirmed items in the same list where
   `normalized_key = candidate.normalized_key` OR the normalized keys
   share a substring of length ≥ 6.
2. If zero matches, set `dedup_decision='unique'` and move on.
3. If one or more matches, send each (candidate, match) pair to
   `jobs` with `LIST_DEDUP_MODEL` (default `claude-sonnet-4`) and
   the list's active dedup prompt:
   `<dedup_prompt>\n\nA: <candidate>\nB: <existing item>\n\nAre A and B the same thing? Answer JSON: {same: boolean, confidence: number, reasoning: string}.`
4. If any pair returns `same=true` with `confidence >=
   LIST_DEDUP_CONFIDENCE_THRESHOLD` (default `0.7`), set
   `dedup_decision='duplicate'` and `dedup_matched_item_id` to the
   first such match. The candidate is short-circuited — it does not go
   to the judging panel.
5. If any pair returns `same=true` with confidence below the
   threshold, set `dedup_decision='ambiguous'` and let the candidate
   proceed to judging but flag it for the review queue.

The dedup call is a single-model `jobs` call, not a `polls` fan-out.
The dedup prompt is precise by construction (the user wrote it for this
specific list) and the question is closed-form — a panel adds cost
without changing outcomes in the common case.

### 4.3 Judging (polls consensus)

Every candidate that survived dedup (`unique` or `ambiguous`) goes to a
`polls` run. This is where the consensus mechanism lives.

1. Submit a `polls` request with `LIST_JUDGE_PANEL_SIZE` (default `3`)
   judges drawn from disjoint model families. The default panel is
   `claude-sonnet-4`, `gpt-4o`, `gemini-2-flash`. Each judge receives:
   `<definition_prompt>\n\n<positive_examples_block>\n\n<negative_examples_block>\n\nCandidate:\n<label, body, source_url>\n\nDoes this candidate belong on the list? Answer JSON: {verdict: "yes"|"no", confidence: number, reasoning: string}.`
2. For each judge response, insert a `votes` row with the verdict,
   confidence, reasoning, tokens, cost.
3. Aggregate votes into a single decision:

   | Yes votes | Avg confidence | Decision |
   |-----------|----------------|----------|
   | 3 / 3 | ≥ `LIST_JUDGE_ACCEPT_THRESHOLD` (default `0.7`) | `accept` — promote to `confirmed` |
   | 3 / 3 | < `LIST_JUDGE_ACCEPT_THRESHOLD` | `escalate` — set status `pending` |
   | 2 / 3 | any | `escalate` — set status `pending` |
   | ≤ 1 / 3 | any | `reject` — set status `rejected` |

   Disagreement (2-of-3) is **never** silently treated as acceptance —
   it lands in the review queue with each judge's rationale logged so
   the user can disposition it. A single "no" from a 3-of-3-needed
   acceptance is enough to escalate.

4. On `accept`, insert an `items` row with `status='confirmed'` and
   point `candidates.promoted_item_id` at it. On `escalate`, insert an
   `items` row with `status='pending'`. On `reject`, set
   `candidates.judge_decision = 'reject'` so the negative signal is
   recoverable for the next discovery run's "do not propose" block: the
   rejected candidate row (with its `votes.reasoning` entries) is queried
   directly from `candidates` — no `items` row is needed for the rejection
   to appear in the do-not-propose block. (An `items` row with
   `status='rejected'` is a separate code path used only by the user
   feedback sweep; do NOT use `items.status='rejected'` as the source for
   the do-not-propose block.)

**Asymmetric thresholds, by design.** The research is consistent that
high-stakes accept decisions should require unanimity while a single
strong "no" should be enough to keep something out. Lists are
high-stakes for the user (a rejected candidate they wanted is
recoverable; a polluted list is not), so the default biases toward the
review queue. The user can lower the bar per list by setting a
per-list override (future work).

### 4.4 Removal sweep

If `include_removal_sweep=true` (or if the run was triggered by the
scheduler with a per-list `removal_interval_hours` set), the same run
also re-checks confirmed items against the removal prompt.

For each confirmed item:

1. Send to a `polls` run with the same panel as judging. Prompt:
   `<removal_prompt>\n\nItem:\n<label, body, source_url>\n\nShould this item be removed? Answer JSON: {remove: boolean, confidence: number, reasoning: string}.`
2. Aggregate with the same supermajority rule as §4.3 (3-of-3 "remove"
   with avg confidence ≥ threshold → remove; otherwise keep).
3. On remove, insert a new `items` row with `status='removed'` keyed
   to the same `canonical_id`.

The removal sweep is run-bounded — at most
`LIST_REMOVAL_BATCH_SIZE` (default `25`) confirmed items per run, ordered
by `last_checked_at ASC NULLS FIRST` (never-checked items first, then
least-recently-checked). `last_checked_at` is a denormalized
`timestamptz` column on the `items` table (nullable; `NULL` means the
item has never been examined by a sweep). After the sweep examines an
item — whether it is removed or retained — the item's `last_checked_at`
is set to `now()`, moving it to the back of the rotation. This ensures
that over successive sweeps all confirmed items are visited, with
never-checked items always taking priority. This caps cost and keeps
the rotation fair across all confirmed items.

---

## 5. Prompt iteration

The four prompts evolve via **append-only few-shot example growth**.
The user's prose is never rewritten by the system. Instead, every
accept/reject the user makes is filed into one of two per-list
example stores; on the next discovery or judge run, a curated slice
of those examples is interpolated into the prompt template as paired
positive and negative anchors.

### 5.1 Why few-shot append, not optimizer-driven rewrite

The literature splits prompt iteration into three families: automated
optimizers (DSPy / GEPA / TextGrad), example-list growth, and
prompt-as-code versioning. Optimizers produce the largest quality
jumps but require a labeled eval set, batch offline runs, and human
review of the rewritten prompt before it ships. Example-list growth
is incremental, ops-light, and gives the user fully interpretable
control — every example in the prompt traces back to a specific
accept/reject the user clicked. Versioning is orthogonal and we apply
it to the user's own prompts via `prompt_revisions` (§3.5).

For a curation service driven by single-click user feedback, the
right primary mechanism is example growth with paired positives and
negatives. Reserve optimizer-driven rewrites for an explicit offline
recompile once a list has accumulated enough feedback to serve as a
training set; the spec does not include that loop in v1.

### 5.2 Assembling the example blocks

On every run, the discovery and judge prompts are assembled from
templates by interpolating two blocks:

```
<positive_examples_block> = "Examples that belong on the list:\n" +
    join(top_N_positives, "- {label} — {reason or default}")

<negative_examples_block> = "Examples that do NOT belong on the list:\n" +
    join(top_M_negatives, "- {label} — {reason or default}")
```

`top_N_positives` is the most recent `LIST_PROMPT_POSITIVE_K`
(default `8`) confirmed items by `feedback_events.created_at DESC`,
filtered to those with `verdict='positive'`. `top_M_negatives` is the
most recent `LIST_PROMPT_NEGATIVE_K` (default `4`) rejected or
removed items by the same key. Both blocks are length-capped at
`LIST_PROMPT_EXAMPLES_CHAR_BUDGET` (default `2000` characters); oldest
examples are dropped first.

The asymmetric default (8 positive, 4 negative) reflects the
research: a small negative gallery is high-signal but the prompt
should still be dominated by positives. Pure negative-heavy prompts
nudge the model toward over-rejection.

### 5.3 When the prompts themselves change

The user can rewrite any of the four prompts directly via
`PATCH /api/list/:slug/prompts` (§2.3). Each rewrite creates a new
`prompt_revisions` row and repoints `lists.active_*_id`. The few-shot
example blocks are unchanged by this — they continue to grow against
the same `feedback_events` history. A user who substantially changes
the definition prompt may want to also clear stale examples; the spec
exposes `DELETE /api/list/:slug/feedback?before=<ts>` (admin only)
for that.

### 5.4 What is intentionally not done

- **No automatic prompt rewriting.** The system never edits the user's
  own prose. Optimizer-style rewrites are out of scope for v1.
- **No example deduplication.** If the same item is accepted then
  rejected then accepted again, all three feedback events are
  recorded; the example block uses the most recent and drops the
  older entries off the back of the time-ordered window.
- **No per-judge prompt customization.** All judges in a `polls` panel
  see the same prompt. Variance comes from model diversity, not
  prompt diversity.

---

## 6. Refresh

Lists with `refresh_interval_hours` set are periodically re-discovered.
Lists with `removal_interval_hours` set are periodically re-checked for
removal.

### 6.1 Manual refresh

`POST /api/list/:slug/refresh` (§2.4) runs the full pipeline once. This
is the "Check again" button on the dashboard. It returns either the
completed run summary (sync) or a run id to poll (async).

### 6.2 Scheduler

A background loop (controlled by `LIST_SCHEDULER_ENABLED`) runs every
`LIST_SCHEDULER_INTERVAL_MS`:

1. Find lists where `next_refresh_at <= now()`, up to
   `LIST_SCHEDULER_BATCH_SIZE`.
2. For each, run the discovery → dedup → judge pipeline. Set
   `include_removal_sweep` if the list has a `removal_interval_hours`
   set. (v1 simplification: the scheduler does not yet track a per-list
   "last removal sweep at", so it runs the sweep on every scheduled
   refresh of a list with a removal cadence rather than gating on
   sweep age. This is bounded because the removal sweep is itself
   batch-capped — see §4.4.)
3. On success, set
   `next_refresh_at = now() + refresh_interval_hours` and update
   counters.
4. On failure, record the error on the `runs` row and skip until the
   next cycle. (v1 does not retry within a cycle — the next scheduled
   cycle re-attempts the list naturally, and LLM retries are costly.)

### 6.3 Cost ceiling

Each run is capped at `LIST_MAX_RUN_COST_USD` (default `5.00`). The
discovery step is allowed up to one `jobs` call; the dedup step
is capped at `LIST_DEDUP_MAX_PAIRS` (default `20`) `jobs` calls;
the judge step is capped at `LIST_JUDGE_MAX_CANDIDATES` (default `20`)
`polls` runs. If the running cost crosses the ceiling mid-run, the
remaining work is enqueued for the next run with the cost remainder
logged on the current run's row.

> **Status (deferred — token→USD conversion):** there is no token→USD
> price table yet, so every phase reports `cost_usd = 0`, the
> `LIST_MAX_RUN_COST_USD` ceiling never trips, and the active bounds are
> the structural per-phase caps above. The mid-run cost-remainder enqueue
> is likewise not yet implemented — were the ceiling to trip (only
> possible once costs are priced), the run would stop dispatching for that
> phase without enqueuing a remainder. The USD ceiling and the
> remainder-enqueue activate together once conversion lands; the per-model
> token counts that conversion needs are already recorded (candidates +
> votes).

### 6.4 Demand-driven refresh

Most lists won't have a refresh interval — they refresh when the user
clicks "Check again." This is the cheapest model: tokens are spent
only when the user signals they want fresh discovery.

---

## 7. Configuration

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | yes | — | Postgres connection (`list` role). |
| `JOBS_BASE_URL` | no | — | Origin of the jobs service for single-model calls. (`COMPLETE_BASE_URL` accepted with a deprecation log during the compat window.) When the full `JOBS_*` + `POLLS_*` set is absent the discovery/refresh pipeline is disabled and `POST /api/list/:slug/refresh` returns 503; read endpoints are unaffected. |
| `JOBS_API_KEY` | no | — | Bearer token for the jobs service. (`COMPLETE_API_KEY` accepted with a deprecation log during the compat window.) |
| `JOBS_SPECIALIST_ID` | no | — | Specialist UUID for jobs service-to-service calls. (`COMPLETE_SPECIALIST_ID` accepted with a deprecation log during the compat window.) |
| `POLLS_BASE_URL` | no | — | Origin of polls for multi-model fan-out. |
| `POLLS_API_KEY` | no | — | Bearer token for polls. |
| `ELOQUENT_API_KEY` | yes | — | Master key for admin routes. |
| `ACCOUNT_BASE_URL` | no | — | Origin of the account service. When set together with `ACCOUNT_API_KEY`, enables `touchLastUsed` on each valid key (auth.md §3.4). Compose follow-up. |
| `ACCOUNT_API_KEY` | no | — | Bearer token for the AccountClient (auth.md §6). |
| `ACCOUNT_INTERNAL_SECRET` | no | — | HMAC secret for AccountClient gated endpoints (auth.md §6.1). Not required for `touchLastUsed`. Compose follow-up. |
| `APP_BASE_URL` | no | `http://localhost:3000` | Public origin. |
| `PORT` | no | `3000` | HTTP listen port. |
| `LIST_DISCOVERY_MODEL` | no | `claude-sonnet-4` | Model for the discovery `jobs` call. |
| `LIST_DEDUP_MODEL` | no | `claude-sonnet-4` | Model for the dedup pairwise `jobs` calls. |
| `LIST_JUDGE_MODELS` | no | `claude-sonnet-4,gpt-4o,gemini-2-flash` | Comma-separated list of models for the polling judge panel. |
| `LIST_DEDUP_CONFIDENCE_THRESHOLD` | no | `0.7` | Confidence floor for treating a candidate as a duplicate. |
| `LIST_JUDGE_PANEL_SIZE` | no | `3` | Number of judges in the polls panel. |
| `LIST_JUDGE_ACCEPT_THRESHOLD` | no | `0.7` | Avg confidence floor for an `accept` decision. |
| `LIST_JUDGE_MAX_CANDIDATES` | no | `20` | Max candidates judged per run. |
| `LIST_DEDUP_MAX_PAIRS` | no | `20` | Max LLM dedup pair calls per run. |
| `LIST_PROMPT_POSITIVE_K` | no | `8` | Positive few-shot examples interpolated per prompt. |
| `LIST_PROMPT_NEGATIVE_K` | no | `4` | Negative few-shot examples interpolated per prompt. |
| `LIST_PROMPT_EXAMPLES_CHAR_BUDGET` | no | `2000` | Total characters for the combined example blocks. |
| `LIST_REMOVAL_BATCH_SIZE` | no | `25` | Confirmed items checked per removal sweep. |
| `LIST_SCHEDULER_ENABLED` | no | `true` | Enable/disable the background scheduler. |
| `LIST_SCHEDULER_INTERVAL_MS` | no | `60000` | Scheduler tick interval. |
| `LIST_SCHEDULER_BATCH_SIZE` | no | `5` | Lists per scheduler tick. |
| `LIST_MAX_RUN_COST_USD` | no | `5.00` | Per-run cost ceiling. |

---

## 8. Authentication

All routes require a bearer token. Auth is implemented via the shared
`eloquentsurfaces/auth` module (`lib/surfaces/src/auth/`) using
`createKeyValidator` + `createAuthMiddleware` (auth.md §§3.1–3.3).

### 8.1 Token resolution

`createKeyValidator` is configured with:

- `schema: "account"` — queries `account.api_keys` with a **LEFT JOIN**
  so service keys (`specialist_id IS NULL`) validate correctly.
  (auth.md §9 deliberate change 1)
- `masterKey: ELOQUENT_API_KEY` — master-key short-circuit before the DB.
- `onValidKey: accountClient.touchLastUsed(keyHash)` — fire-and-forget
  touch via AccountClient (auth.md §3.4). Only wired when
  `ACCOUNT_BASE_URL` + `ACCOUNT_API_KEY` are both present; otherwise
  `onValidKey` is omitted entirely.

Auth failures collapse to the canonical bodies (auth.md §3.3):
- Missing/empty Authorization header → 401 `{"error":"Authentication required"}`.
- Bad/revoked/expired/disabled token → 401 `{"error":"Invalid or revoked API key"}`.
- Non-`eqk-` tokens are rejected without any DB query (auth.md §3.2 step 1).

Auth context lives at the `eqAuth` context key; route code reads it via
`getAuth(c)` — not the legacy `specialistId`/`isMaster` context keys
the pre-adoption middleware set.

### 8.2 Route auth tiers

- **Read** (`GET /api/list/:slug`, `GET /api/list/:slug/runs`,
  `GET /api/list/:slug/prompts`): any valid bearer token.
- **Write** (`POST /api/list`, `PATCH /api/list/:slug/prompts`,
  `POST /api/list/:slug/refresh`,
  `POST /api/list/:slug/items/:id/decision`,
  `DELETE /api/list/:slug`): master key only in v1. Future versions may
  support per-list ACLs.
- **Admin** (`POST /api/admin/*`, `DELETE /api/list/:slug/feedback`):
  master key only.

`POST /api/list/:slug/refresh` is a write because it spends tokens and
mutates the candidates/items/votes tables. `POST
/api/list/:slug/items/:id/decision` is a write because it changes item
status and appends to the feedback signal.

Master-only routes are gated by a local `requireMaster` middleware that
reads `getAuth(c)?.isMaster` (not the legacy `c.get("isMaster")`).

### 8.3 Deliberate behavior changes at adoption (auth.md §9 for list)

1. **Service keys validate** — the INNER JOIN in the pre-adoption middleware
   dropped `specialist_id IS NULL` rows; they now pass the LEFT JOIN (return
   403 on write gates, not 401).
2. **Auth failures stop leaking reason** — revoked / expired / disabled
   all collapse to the same 401 body; no `"API key has been revoked"` etc.
3. **Non-`eqk-` tokens rejected without DB hit** — prefix guard added.
4. **`last_used_at` becomes accurate** — when AccountClient is configured,
   `touchLastUsed` fires on each valid key.

---

## 9. Full HTTP surface

### 9.1 Read tools

Read tools observe state and have no side effects; sibling services
may import the backing functions and call them in-process against the
shared Postgres (cross-schema grants are SELECT-only, so the database
enforces read-only access).

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | none | Health check. |
| `GET` | `/api/list` | read | List all lists. |
| `GET` | `/api/list/:slug` | read | Read list members. Optional `status`, `limit`, `offset`, `since`. |
| `GET` | `/api/list/:slug/runs` | read | Run history. |
| `GET` | `/api/list/:slug/runs/:run_id` | read | Single run detail with per-candidate vote breakdown. |
| `GET` | `/api/list/:slug/prompts` | read | Prompt revision history, grouped by kind. |
| `GET` | `/api/admin/stats` | admin | Aggregate stats (lists, items, votes, cost). |

### 9.2 Mutate tools

Mutate tools effect state and are only legitimately reachable through
this service's HTTP boundary (auth, audit); anything outside the
container — including sibling services — must call them over HTTP,
never by import.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/list` | write | Create a list with its four policy prompts. |
| `PATCH` | `/api/list/:slug/prompts` | write | Update one or more of the four prompts; append to revisions. |
| `POST` | `/api/list/:slug/refresh` | write | Trigger a discovery → dedup → judge run. Returns 503 when the jobs/polls runner is not configured (see §2.4, §7). |
| `POST` | `/api/list/:slug/items/:id/decision` | write | User accepts, rejects, or removes an item. |
| `DELETE` | `/api/list/:slug` | write | Delete the list and all its rows. |
| `DELETE` | `/api/list/:slug/feedback` | admin | Drop feedback events before a timestamp. |
| `POST` | `/api/admin/import` | admin | Bulk import lists with seed items. |

---

## 10. ServiceProfile

```ts
const listServiceProfile: ServiceProfile = {
  coreClaim: "LLM-curated lists that grow with user feedback",
  tagline:
    "Define a list with four prompts — what belongs, how to find it, " +
    "how to dedupe it, when to drop it — and a panel of LLMs maintains " +
    "the list. Accept and reject candidates; the prompts learn your taste.",
  summary:
    "A curated collection of things where curation is done by a panel " +
    "of LLMs and gets better over time. Each list is governed by four " +
    "user-written prompts (definition, discovery, dedup, removal). A " +
    "refresh run discovers candidates, dedupes them against existing " +
    "members, and puts survivors to a multi-model vote. User accept and " +
    "reject signals are appended as paired few-shot examples that " +
    "shape the next run's prompts.",
  useWhen: [
    "You want a curated list of things that grows over time.",
    "You can describe what belongs, where to find it, and when to drop it.",
    "You want LLM consensus, not single-model judgment, on what gets in.",
    "You want the list to learn your taste from your accept/reject clicks.",
  ],
  doNotUseWhen: [
    "You need a CRM or a contact database.",
    "You need vector similarity search.",
    "You need to store operational data with a single authoritative value.",
    "You need to run inference directly (use jobs or polls).",
    "You need a general agent runtime (use lib/agents).",
  ],
  inputs: [
    "Four policy prompts: definition, discovery, dedup, removal.",
    "A stream of user accept/reject decisions on candidates.",
    "Optional refresh and removal cadences.",
  ],
  outputs: [
    "The confirmed members of the list with full provenance.",
    "A review queue of pending candidates with judge vote breakdowns.",
    "Run history with cost and consensus telemetry.",
  ],
  decisionRule:
    "Choose list when you want a curated collection that an LLM panel " +
    "maintains for you, with user feedback steering quality over time. " +
    "Think of it as a self-updating spreadsheet where the rows are " +
    "voted in by a jury of models.",
  endpoint: "GET /api/list/:slug",
};
```

---

## 11. Surfaces

Standard `eloquentsurfaces` integration. Agent console at `/`, API at
`/api/*`, human dashboard at `/app`.

The human dashboard is the primary surface for owners. It shows a
three-bucket layout — **Confirmed**, **Pending review**, **Rejected** —
matching the research-backed UX pattern for human-curated LLM-grown
lists. Each item carries inline provenance: source URL, discovery
model, and the per-judge vote breakdown. A "Check again" button maps
to `POST /api/list/:slug/refresh`. The four policy prompts are
editable in a side panel; each save creates a new revision and the
current active revisions are visually marked.

---

## 12. Relationship to other services

**lookup.** Lookup answers "what is the value of X?" with confidence
decay over a history of assessments. List answers "what are the X?"
with consensus voting over a panel of judges. They share the
append-only, history-preserving, prompt-driven shape; they differ in
cardinality (one value vs many members) and in aggregation (newest
non-outlier vs supermajority of a jury). A list whose members are
each tracked as a lookup key is a valid composition pattern but not
something either service automates.

**polls.** Every consensus vote is a `polls` run. List does not
implement multi-model fan-out itself; it submits a single request per
candidate and trusts polls to dispatch the panel and tally responses.

**jobs.** Discovery and dedup use single-inference `jobs`
calls — discovery is generative and benefits from one strong model;
dedup is a closed question with a precise user-written prompt. Both
go through `jobs` rather than `polls`.

**agents.** List does not use `lib/agents`. The discovery → dedup →
judge pipeline is plain orchestration code inside this service. The
"agent workflow" is implemented as straight-line calls to the
jobs and polls primitives.

---

## 13. Implementation status

Core service is implemented (commits 1bafd40 spec / 529b57f test / 054bc23 src).

### 13.1 Auth adoption (this PR)

Adopts `eloquentsurfaces/auth` per auth.md §8 (list row) and §9:

- `src/middleware/auth.ts` replaced by `createKeyValidator` +
  `createAuthMiddleware` from `eloquentsurfaces/auth`.
- `requireMaster` local middleware rebuilt on `getAuth(c)?.isMaster`.
- `principalFromAuth` wired into `web/mount.ts` `resolvePrincipal`.
- `touchLastUsed` conditional on `ACCOUNT_BASE_URL` + `ACCOUNT_API_KEY`
  presence (compose follow-up).

Build sequence (completed):

1. Database schema (lists, items, candidates, votes, prompt_revisions, feedback_events, runs).
2. Pure-function pipeline pieces: normalize, dedup prefilter, vote aggregation, example-block assembler.
3. ServiceModule + read/write routes.
4. Discovery → dedup → judge pipeline driver.
5. Removal sweep.
6. Scheduler.
7. Admin routes (import, stats, feedback purge).
8. **Auth adoption** — `eloquentsurfaces/auth` (this task).
9. **Web surfaces** — three-bucket dashboard (Confirmed / Pending review /
   Rejected) with check-again and prompt editing, plus the agent console
   (`src/web/human/`, `src/web/agent/`), mounted via `mountListWeb`
   (`service.ts`); end-to-end `scripts/smoke.mjs` added in 30b0670. The web
   mount and static surfaces are not yet covered by automated tests.

Deferred:

10. Docker/Caddy (`ELOQUENT_SERVICE=list`, `list.eloquentanalytics.com`).
11. `ACCOUNT_BASE_URL` / `ACCOUNT_API_KEY` wired into docker-compose (compose follow-up).

---

## 14. Open questions

Decisions left for future revisions of this spec. None block v1; each
records what v1 does, why, and the trigger that should make us revisit.

### 14.1 Per-list judge panel composition

V1 uses one global panel for every list — `LIST_JUDGE_PANEL_SIZE` judges
drawn from a fixed cross-family default (Claude, GPT, Gemini). Different
lists may benefit from different juries: a list of legal cases wants
different judges than a list of music releases, and some lists may
warrant a larger or smaller panel. The fix is a per-list override stored
on `lists` and read by the judge step (§4.3). **Trigger to revisit:**
the first list whose owner asks for a non-default model mix or a
non-default panel size.

### 14.2 Threshold tuning

The default thresholds (3/3 yes with avg confidence ≥ 0.7 to confirm;
≤ 1/3 to reject; anything else escalates to pending) bias toward the
review queue. This is the right default for a high-stakes curated list,
but if the queue grows faster than the user can disposition it the bar
should relax — for example, 2/3 yes with high confidence as an
auto-accept. Per-list overrides on `lists` for accept threshold, reject
threshold, and confidence floor would cover the cases without changing
the global defaults. **Trigger to revisit:** any list whose pending
queue grows past ~50 items without user action for a week, or owner
feedback that the queue is too noisy to keep up with.

### 14.3 Embedding tier for dedup

§4.2 skips the embedding tier on the assumption that lists hold tens to
low thousands of items. Two failure modes will eventually force this
back in: the N² LLM pairwise call cost dominates once a list crosses
~10k confirmed members, and the normalized-string prefilter misses real
duplicates that share no substring (legal name vs. trade name, English
vs. transliterated). Adding the tier means a vector index, an embedding
model dispatch, and a per-list cosine threshold; the LLM tier above it
stays as the final arbiter. **Trigger to revisit:** the first list
whose confirmed count crosses 5,000, or any list where the user reports
duplicate members the prefilter missed.

### 14.4 Optimizer-driven prompt rewrites

§5 deliberately limits prompt iteration to few-shot example growth.
Optimizer-driven rewrites (DSPy, GEPA, TextGrad) are out of scope for
v1 because they require a labeled eval set, batch offline runs, and
human review of the rewritten prompt before it ships. Once a list has
several hundred feedback events the eval set is large enough to drive
an offline recompile loop; the result would be a proposed new revision
of the discovery or judge prompt, written to `prompt_revisions` but
**not** auto-activated — the user reviews and accepts. **Trigger to
revisit:** the first list to accumulate more than ~500 feedback events,
or owner feedback that few-shot growth has hit a quality ceiling.

### 14.5 Removal sweep batch size

§4.4 caps the removal sweep at 25 confirmed items per run. For a list
of 500 members that is twenty sweeps to fully re-check, which at a
24-hour scheduler cadence is roughly three weeks of latency between
removal checks on any given item. The cap exists to bound cost, not for
correctness; either the batch size grows with list size, or the per-run
cost ceiling (`LIST_MAX_RUN_COST_USD`) becomes the only bound and the
batch is sized to spend what the budget allows. **Trigger to revisit:**
any list where the user reports stale members surviving past their
`removal_interval_hours` window.

---

## 15. References

- `lib/lookup/spec/SPEC.md` — sibling spec; same append-only history pattern.
- `lib/jobs/spec/SPEC.md` — single-inference API (used for discovery and dedup).
- `lib/polls/spec/SPEC.md` — multi-model fan-out (used for judging and removal).
- `lib/models/spec/SPEC.md` — ServiceModule pattern, auth pattern.
- `dev/SERVICE_ACTIVATION.md` — ServiceModule contract.
- `db/bootstrap.sql` — schema provisioning.
