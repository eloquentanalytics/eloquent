# Data model

Snapshot of the current Postgres schema across services. One database (`eloquent` on DO managed Postgres), one schema per service, cross-schema reads allowed, writes constrained to the owning schema by Postgres roles + grants. See `db/bootstrap.sql` for provisioning.

This document describes what exists *today*. It is not a target-state spec.

## Schemas and ownership

| Schema | Owner role | Source of truth | Notes |
|---|---|---|---|
| `account` | `account` | `lib/account/src/schema.ts` (`ensureSchema`, runs on boot) | Identity, keys, billing |
| `complete` | `complete` | `db/bootstrap.sql` (schema only) | No application tables currently. Previously held `eloquentcomplete.api_keys`; that path was removed when `lib/complete/src/auth/pg-store.ts` was deleted in favor of cross-schema reads from `account.api_keys` via `lib/complete/src/auth/account-store.ts`. Schema and role were renamed from `eloquentcomplete` by `db/rename-complete.sql` |
| `polls` | `polls` | `lib/polls/src/db/schema.ts` (Drizzle), migrations in `lib/polls/drizzle/` | Self-contained legacy schema; some tables (`users`, `api_keys`, `processed_events`) duplicate concepts now owned by `account` |
| `public` | — | — | Unused for application data |

`surfaces` is stateless — no role, no schema.

### Permission matrix (from `db/bootstrap.sql`)

Each role has full read+write on its own schema. Cross-schema access is `SELECT`-only and is granted only for the documented exceptions listed below. Cross-schema writes are never granted; services delegate mutations through the owning service's HTTP API.

| Reader \ Writer | `polls.*` | `complete.*` | `account.*` |
|---|---|---|---|
| `polls` | RW | R | R (exception (b)) |
| `complete` | R | RW | R (exception (a)) |
| `account` | R (exception (c)) | R (exception (c)) | RW |

### Cross-schema read exceptions

The rule is: services read only their own schema. The grants below are explicit exceptions, each with a documented reason. Any new cross-schema read added to `db/bootstrap.sql` should land with a matching entry here, or it should fail review.

| ID | Reader | Reads | Reason | Code path |
|---|---|---|---|---|
| (a) | `complete` | `account.api_keys`, `account.specialists` | Hot auth path — every authenticated request must validate a bearer token; HTTP delegation would add a network hop per call | `lib/complete/src/auth/account-store.ts` |
| (b) | `polls` | `account.api_keys`, `account.specialists` | Same as (a) | `lib/polls/src/lib/account-reads.ts` |
| (c) | `account` | `polls.*`, `complete.*` | Cross-reference reads for migration tooling and operator inspection. Not a hot path | — |

## `account` schema

DDL: `lib/account/src/schema.ts`.

### `account.specialists`

The identity record. One row per human user, wallet user, or programmatically-provisioned principal.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `auth0_user_id` | `text` | no | — | Unique. For wallet logins, set to `wallet|<address>`; for programmatic provisions, `provisioned|<label>` |
| `email` | `text` | no | — | |
| `role` | `text` | no | `'user'` | Application role (`user`, `admin`) — single-column RBAC |
| `stripe_customer_id` | `text` | yes | — | Unique. Set by `ensureStripeCustomer()` |
| `stripe_subscription_id` | `text` | yes | — | Unique. Metered subscription created alongside customer |
| `wallet_address` | `text` | yes | — | Unique. For SIWE-authenticated specialists |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | |

### `account.api_keys`

Hashed API keys for specialist authentication. Plaintext shown once at issuance. Also holds **service keys** (rows where `specialist_id IS NULL`) for service-to-service auth.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `specialist_id` | `uuid` | yes | — | FK → `account.specialists(id)`. NULL for service keys |
| `key_hash` | `text` | no | — | Unique. SHA-256 of plaintext |
| `key_prefix` | `text` | no | — | First 8 chars of plaintext, for display |
| `label` | `text` | no | `''` | User-facing name |
| `last_used_at` | `timestamptz` | yes | — | Fire-and-forget update from hot auth path |
| `revoked_at` | `timestamptz` | yes | — | Soft delete |
| `created_at` | `timestamptz` | no | `now()` | |

### `account.processed_events`

Webhook idempotency. Used by Stripe webhook handler to deduplicate event delivery.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `event_id` | `text` | no | — | Unique. External event ID (e.g., Stripe `evt_...`) |
| `event_type` | `text` | no | — | Event category |
| `processed_at` | `timestamptz` | no | `now()` | |

## `complete` schema

DDL: `db/bootstrap.sql` provisions the schema and role. **No application tables are currently created by code.** The previous `eloquentcomplete.api_keys` table (created by the deleted `lib/complete/src/auth/pg-store.ts`) has been superseded by cross-schema reads from `account.api_keys` (`lib/complete/src/auth/account-store.ts`).

The schema is retained because the deployment still uses the `complete` role for its database connection, and the role needs to own a schema even if no tables live in it yet. Future complete-owned tables (run state, idempotency, queue persistence) will land here.

Schema and role were renamed from `eloquentcomplete` to `complete` by `db/rename-complete.sql`. Environments provisioned before the rename must run that script once before re-running `db/bootstrap.sql`.

Non-Postgres state used by the complete service:

| Key prefix | Purpose | Source |
|---|---|---|
| `eq:job:{id}` | Job hash (request, result, status, attempts, timestamps) | `lib/complete/src/queue/client.ts` |
| `eq:queue:pending` | Sorted set of available jobs, scored by `nextAttemptAt` | `lib/complete/src/queue/client.ts` |
| `eq:set:processing` | Set of in-flight job IDs | `lib/complete/src/queue/client.ts` |

The complete service also caches API key validations in process memory (`lib/complete/src/auth/cache.ts`, TTL `KEY_CACHE_TTL_MS`, default 60 s) — not in Redis.

## `polls` schema

DDL: `lib/polls/src/db/schema.ts` (Drizzle ORM). Initial migration `lib/polls/drizzle/0000_equal_vector.sql`; subsequent migrations 0001–0008 in the same directory.

### `polls.users`

**Overlaps with `account.specialists`.** Predates the account service extraction. Polls still writes here; the migration toward a single identity record in `account.specialists` is in progress (see `lib/polls/src/lib/account-reads.ts` and `lib/polls/src/lib/account-client.ts`, which read account and delegate writes to account over HTTP).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `auth0_user_id` | `text` | no | — | Unique |
| `email` | `text` | no | — | |
| `stripe_customer_id` | `text` | yes | — | Unique |
| `stripe_subscription_id` | `text` | yes | — | Unique |
| `wallet_address` | `text` | yes | — | Unique |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | |

### `polls.api_keys`

**Overlaps with `account.api_keys`.** Polls predates account; the hot auth path now reads `account.api_keys` directly (`lib/polls/src/lib/account-reads.ts:lookupApiKeyFromAccount`).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `key_hash` | `text` | no | — | Unique. SHA-256 of plaintext |
| `key_prefix` | `text` | no | — | |
| `label` | `text` | no | `'default'` | |
| `last_used_at` | `timestamptz` | yes | — | |
| `revoked_at` | `timestamptz` | yes | — | |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.processed_events`

**Overlaps with `account.processed_events`.** Webhook idempotency for Stripe (and historically other webhook sources handled directly by polls).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `event_id` | `text` | no | — | Unique |
| `event_type` | `text` | no | — | |
| `processed_at` | `timestamptz` | no | `now()` | |

### `polls.processed_deposits`

x402 / on-chain deposit idempotency. Keyed by on-chain transaction hash to prevent replay.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `tx_hash` | `text` | no | — | Unique. On-chain transaction hash |
| `deposit_id` | `text` | no | — | External deposit identifier |
| `payer_address` | `text` | no | — | |
| `amount_usd` | `numeric(10,2)` | no | — | |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.siwe_nonces`

Sign-In With Ethereum nonce store. Database-backed so the nonce is valid across all polls instances.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `nonce` | `text` | no | — | PK |
| `expires_at` | `timestamptz` | no | — | Sweep on read |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.ep_inputs`

The input record for a poll request. One row per poll the user submits.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `prompt` | `text` | no | — | |
| `options` | `jsonb` | no | — | Array of options to vote across |
| `poll_type` | `text` | no | `'fptp'` | Voting method (`fptp`, future: `ranked`, etc.) |
| `model_preset` | `text` | yes | — | Named preset of models |
| `confidence_threshold` | `numeric(4,3)` | yes | — | Early-termination threshold |
| `max_cost_usd` | `numeric(10,2)` | yes | — | Budget ceiling for this poll |
| `surface` | `text` | yes | — | Surface that originated the poll |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.ep_results`

The result record for a completed poll. Stores the tally, vote breakdown, cost, and lifecycle metadata. The application uses `result_id` (text) as the externally-shown identifier — separate from the internal `id` UUID.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `result_id` | `text` | no | — | Unique. External identifier |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `input_id` | `uuid` | no | — | FK → `polls.ep_inputs(id)` |
| `gate_id` | `text` | no | — | Identifier of the gate that ran this poll |
| `dial_session_id` | `text` | yes | — | Dial session correlation |
| `status` | `text` | no | — | Lifecycle status |
| `poll_type` | `text` | no | `'fptp'` | |
| `winning_option` | `text` | yes | — | Resolved winner (null if tie / failed) |
| `is_tie` | `boolean` | no | `false` | |
| `tally` | `jsonb` | no | — | Per-option vote counts |
| `votes` | `jsonb` | no | — | Per-model votes (raw) |
| `total_cost_usd` | `numeric(10,6)` | no | `0` | Aggregated model costs |
| `meter_event_identifier` | `text` | yes | — | Stripe meter event ID for this poll's spend |
| `models_requested` | `integer` | no | — | |
| `models_succeeded` | `integer` | no | — | |
| `models_failed` | `integer` | no | `0` | |
| `models_skipped` | `integer` | no | `0` | |
| `early_terminated` | `boolean` | no | `false` | Terminated before all models voted |
| `termination_reason` | `text` | yes | — | |
| `confidence_threshold` | `numeric(4,3)` | yes | `0.950` | |
| `max_cost_usd` | `numeric(10,2)` | yes | `1.00` | |
| `gather_ms` | `integer` | yes | — | Time spent gathering model votes |
| `total_ms` | `integer` | yes | — | End-to-end latency |
| `surface` | `text` | yes | — | |
| `visibility` | `text` | no | `'private'` | `private` / `public` |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.poll_sessions`

Async poll lifecycle record. Used by the stateful poll surface to track a poll from submission to result while the work runs asynchronously.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `status` | `text` | no | `'pending'` | Session status |
| `question` | `text` | no | — | |
| `options` | `jsonb` | no | — | |
| `poll_type` | `text` | no | `'fptp'` | |
| `preset` | `text` | yes | — | |
| `confidence_threshold` | `numeric(4,3)` | yes | — | |
| `max_cost_usd` | `numeric(10,2)` | yes | — | |
| `surface` | `text` | yes | — | |
| `result_id` | `text` | yes | — | Set when result is published |
| `error` | `text` | yes | — | |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | |

### `polls.poll_feedback`

User feedback on a poll outcome (correct / incorrect, optional confidence and notes).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `poll_id` | `text` | no | — | Stored as text to match `ep_results.result_id` |
| `user_id` | `uuid` | yes | — | FK → `polls.users(id)`. Anonymous feedback allowed |
| `outcome_correct` | `boolean` | yes | — | |
| `confidence` | `numeric(3,2)` | yes | — | |
| `notes` | `text` | yes | — | |
| `created_at` | `timestamptz` | no | `now()` | |

### `polls.poll_subscriptions`

User-to-result subscription mapping. Drives the "results I'm watching" surface.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `polls.users(id)` |
| `result_id` | `text` | no | — | |
| `created_at` | `timestamptz` | no | `now()` | |
| | | | | Unique constraint on `(user_id, result_id)` |

## Cross-schema reads in current code

| Reader | Query | Purpose |
|---|---|---|
| `complete` | `SELECT … FROM account.api_keys k LEFT JOIN account.specialists s …` | Hot auth path — exception (a) (`lib/complete/src/auth/account-store.ts`) |
| `polls` | `SELECT … FROM account.api_keys k JOIN account.specialists s …` | Hot auth path — exception (b) (`lib/polls/src/lib/account-reads.ts`) |

Writes never cross schemas. Polls delegates account-domain writes (specialist upsert, key issue/revoke, Stripe customer ensure, balance, meter, credit grant) over HTTP via `lib/polls/src/lib/account-client.ts`. Complete delegates key issue/revoke through `lib/complete/src/auth/account-client.ts` (calling account's `POST /api/keys`, `GET /api/keys`, `DELETE /api/keys/:id`). The hot read path stays direct under exception (a).

## Known duplication / migration in flight

| Concept | Authoritative location | Shadow copy | Status |
|---|---|---|---|
| Identity | `account.specialists` | `polls.users` | Polls still writes to its own `users`; reads from account for auth. Full retirement of `polls.users` is a polls refactor not yet scheduled |
| API keys | `account.api_keys` | `polls.api_keys` | Same as above. Both polls and complete authenticate against `account.api_keys`; `polls.api_keys` is not actively used on the auth hot path |
| Webhook idempotency | `account.processed_events` (Stripe), `polls.processed_events` (polls-handled webhooks) | — | Owned by whichever service handles the webhook endpoint. Not a duplicate per se — different events |
