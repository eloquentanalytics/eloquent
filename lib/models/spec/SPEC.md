# Models Library Specification

Language-neutral specification for the `models` library in the Eloquent monorepo.
This document describes what the library *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `models` service is the single source of truth for AI model metadata in
the Eloquent platform. It replaces three things that are currently separate:
the `eloquentregistry` Python CLI and YAML registry, the `ModelInfo` interface
and preset logic in `lib/polls`, and the LiteLLM proxy's model catalog
endpoints. After migration, all services that need to know what models exist,
what they cost, what they can do, or which worker can serve them query
`models` over HTTP.

The service owns:

- **Model definitions** in Postgres: identity, capabilities, specs, pricing,
  performance, lifecycle, architecture, and classification for every callable
  model variant.
- **Dimension tables**: publishers, serving providers, access technologies,
  capability profiles. Reference data that models join against.
- **Preset groups and structured filtering**: the `PresetCriteria` pipeline
  from polls, relocated here. Named preset groups (broad, fast, strong,
  frontier, etc.) and ad-hoc tag-based filtering.
- **Worker pool configuration**: which worker specialists exist, which
  providers they target, which models they can serve, and the routing
  lookup from model to worker.
- **A discovery/import pipeline**: fetch model lists from provider APIs,
  generate model definitions, import seed data from YAML.

It is delivered both as:

1. A standalone HTTP service (its own port, its own database role, its own
   schema).
2. An importable library: other services can import type definitions
   (`ModelInfo`, `PresetCriteria`) for use in their own code without
   standing up the HTTP server. When imported as a library, no database
   connection is opened, no in-memory cache is warmed, and no HTTP
   server is started. The importer gets types and pure functions only.

### 1.1 Scope

`models` owns the model-definition schema, dimension tables, preset
evaluation, worker-pool configuration, the discovery pipeline, and the
HTTP query surface. It does NOT own inference dispatch, identity, billing,
or the actual provider API calls.

### 1.2 Account integration boundary

**In-process reads (SELECT on account tables):** Bearer-token resolution
reads `account.api_keys` and `account.specialists` directly via the
hot-path SELECT grant, through the shared `eloquentsurfaces/auth`
validator (§4.1). The OIDC identity rule (§4.4) reads
`account.specialists` the same way. No account table is ever written
in-process — the role's grant is SELECT-only.

**HTTP writes (delegated to ACCOUNT_BASE_URL via the shared
`AccountClient`, `lib/surfaces/spec/auth.md` §6):**

| Operation              | Account endpoint                      | Layers          | When called                |
|------------------------|---------------------------------------|-----------------|----------------------------|
| Provision worker       | `POST /api/specialists/agent`         | bearer + HMAC   | Worker creation (§7.2)     |
| Disable worker         | `POST /api/specialists/:id/disable`   | bearer + HMAC   | Worker decommission (§7.5) |
| Touch key usage        | `POST /api/keys/touch`                | bearer + HMAC   | Every key validation, debounced (§4.5) |

Gated (HMAC) calls require `ACCOUNT_INTERNAL_SECRET` (§3). Without it,
worker provision/decommission fail with `502` and key touches are
silently skipped; bearer validation itself is unaffected.

### 1.3 What this service does NOT own

- **Inference routing or dispatch.** Complete routes inference. When complete
  needs to know what provider to call for a model alias, it queries models
  over HTTP. The models service never touches a provider's chat completions
  endpoint.
- **Identity, billing, keys.** Account, as always.
- **The actual provider API calls.** Workers, agent scripts, and polls call
  providers directly. Models tells them what is available and how to address
  it.
- **The LiteLLM proxy.** After migration, LiteLLM is removed entirely.
  Models replaces both its metadata surface and its registry/variants
  endpoint. Inference routing moves to complete + workers.

### 1.4 How sibling services change

- **complete** stops depending on `LITELLM_BASE_URL` and `LITELLM_MASTER_KEY`.
  Its `GET /v1/models` endpoint becomes a proxy to the models service. Complete
  still does inference dispatch — it reads model metadata from models instead
  of litellm.
- **polls** moves `model-registry.ts`, `presets.ts`, `litellm-registry-cache.ts`,
  and `routes/models.ts` out of its codebase. Those become HTTP calls to
  models. Polls' `LITELLM_BASE_URL` env var is removed.
- **agents** does not change. Agent scripts that need model info call the
  models service via fetch.
- **eloquentregistry** (Python repo) gets archived. Its YAML files are imported
  as seed data. The discovery pipeline is rebuilt in TypeScript.

### 1.5 Non-goals

- **Not an inference proxy.** Models describes models; it does not proxy
  chat completion requests.
- **Not a billing system.** Cost metadata is stored here, but actual billing
  and usage accounting live in account.
- **Not a model marketplace.** No user-uploaded models, no model hosting.
- **Not a benchmark runner.** Performance scores are imported, not measured.

---

## 2. Database ownership

The service owns the `models` schema in a shared Postgres deployment. The
spec treats the store generically: tables below define a **data shape**, not
DDL. Types are conceptual (`uuid`, `timestamptz`, `bigint`, `jsonb`, `text`,
`numeric`, `boolean`, `integer`). Constraints name *invariants*; enforcement
is the store's affair.

### 2.1 Provisioning (out of scope for this lib, documented for context)

A separate bootstrap step creates the role `models`, the schema `models`
owned by that role, and a `search_path`. The role is granted `SELECT` on
`account.api_keys` and `account.specialists` (§1.2). It is granted nothing
else outside its own schema. Provisioning lives in `db/bootstrap.sql`.

### 2.2 Dimension tables

Dimension tables are reference data. They change infrequently (when a new
provider or publisher enters the ecosystem). All are seeded from YAML during
the initial import and updated via admin endpoints.

#### Table: `publishers`

| Column         | Type      | Constraints                            |
|----------------|-----------|----------------------------------------|
| `id`           | `text`    | PRIMARY KEY (snake_case, e.g. `openai`)|
| `display_name` | `text`    | NOT NULL                               |
| `website_url`  | `text`    | nullable                               |
| `is_active`    | `boolean` | NOT NULL, default `true`               |
| `created_at`   | `timestamptz` | NOT NULL, default `<now>`          |
| `updated_at`   | `timestamptz` | NOT NULL, default `<now>`          |

~30 rows. Seeded from `eloquentregistry/registry/dimensions/publishers.yaml`.

#### Table: `access_technologies`

How a model is reached: direct API, marketplace, or managed platform.

| Column              | Type      | Constraints                                     |
|---------------------|-----------|-------------------------------------------------|
| `id`                | `text`    | PRIMARY KEY (e.g. `direct_openai`, `openrouter`) |
| `display_name`      | `text`    | NOT NULL                                        |
| `routing_prefix`    | `text`    | NOT NULL — provider routing prefix (e.g. `openai/`, `anthropic/`) |
| `is_marketplace`    | `boolean` | NOT NULL, default `false`                       |
| `is_direct_host`    | `boolean` | NOT NULL, default `false`                       |
| `is_active`         | `boolean` | NOT NULL, default `true`                        |
| `created_at`        | `timestamptz` | NOT NULL, default `<now>`                   |
| `updated_at`        | `timestamptz` | NOT NULL, default `<now>`                   |

~12 rows. Seeded from `eloquentregistry/registry/dimensions/access_technologies.yaml`.

#### Table: `serving_providers`

The entity actually serving inference (may differ from publisher for
marketplace routes).

| Column                | Type      | Constraints                         |
|-----------------------|-----------|-------------------------------------|
| `id`                  | `text`    | PRIMARY KEY (e.g. `openai`, `openrouter`) |
| `display_name`        | `text`    | NOT NULL                            |
| `website_url`         | `text`    | nullable                            |
| `is_direct_model_host`| `boolean` | NOT NULL, default `false`           |
| `is_active`           | `boolean` | NOT NULL, default `true`            |
| `created_at`          | `timestamptz` | NOT NULL, default `<now>`       |
| `updated_at`          | `timestamptz` | NOT NULL, default `<now>`       |

~10 rows. Seeded from `eloquentregistry/registry/dimensions/serving_providers.yaml`.

#### Table: `capability_profiles`

The 8 fixed combinations of tools/reasoning/search support.

| Column                     | Type      | Constraints                                  |
|----------------------------|-----------|----------------------------------------------|
| `id`                       | `text`    | PRIMARY KEY (e.g. `base`, `tools`, `tools_reasoning`) |
| `display_name`             | `text`    | NOT NULL                                     |
| `offers_tools_contract`    | `boolean` | NOT NULL                                     |
| `offers_reasoning_contract`| `boolean` | NOT NULL                                     |
| `offers_search_contract`   | `boolean` | NOT NULL                                     |

8 rows. Fixed; seeded from `eloquentregistry/registry/dimensions/capability_profiles.yaml`.

### 2.3 Core model tables

#### Table: `model_families`

Groups related snapshots (e.g. all GPT-4o variants).

| Column         | Type      | Constraints                                  |
|----------------|-----------|----------------------------------------------|
| `id`           | `text`    | PRIMARY KEY (e.g. `gpt_4o`, `claude_sonnet`) |
| `publisher_id` | `text`    | NOT NULL, FK → `publishers(id)`              |
| `display_name` | `text`    | NOT NULL                                     |
| `is_active`    | `boolean` | NOT NULL, default `true`                     |
| `created_at`   | `timestamptz` | NOT NULL, default `<now>`                |
| `updated_at`   | `timestamptz` | NOT NULL, default `<now>`                |

#### Table: `snapshots`

A versioned model endpoint — the actual callable model before capability
profile is applied.

| Column                       | Type          | Constraints                                                    |
|------------------------------|---------------|----------------------------------------------------------------|
| `id`                         | `text`        | PRIMARY KEY (e.g. `gpt-4o-2024-11-20`)                         |
| `model_family_id`            | `text`        | NOT NULL, FK → `model_families(id)`                            |
| `publisher_id`               | `text`        | NOT NULL, FK → `publishers(id)`                                |
| `display_name`               | `text`        | NOT NULL                                                       |
| `canonical_snapshot_name`    | `text`        | NOT NULL — provider-agnostic name for cross-provider grouping  |
| `is_current`                 | `boolean`     | NOT NULL, default `true`                                       |
| `architecture_group_id`      | `text`        | nullable — ADG code (e.g. `ADG-01`, `ADG-04`)                 |
| `supports_tools`             | `boolean`     | NOT NULL, default `false`                                      |
| `supports_reasoning`         | `boolean`     | NOT NULL, default `false`                                      |
| `supports_web_search`        | `boolean`     | NOT NULL, default `false`                                      |
| `context_window_tokens`      | `integer`     | nullable                                                       |
| `max_output_tokens`          | `integer`     | nullable                                                       |
| `input_cost_per_token`       | `numeric`     | nullable — USD per token                                       |
| `output_cost_per_token`      | `numeric`     | nullable — USD per token                                       |
| `reference_blended_price`    | `numeric`     | nullable — blended $/1M tokens from Artificial Analysis        |
| `median_latency_ms`          | `integer`     | nullable                                                       |
| `median_ttfb_ms`             | `integer`     | nullable                                                       |
| `reference_intelligence_score`| `numeric`    | nullable — Artificial Analysis composite index                 |
| `reference_tokens_per_second`| `numeric`     | nullable                                                       |
| `reference_time_to_first_chunk_in_seconds` | `numeric` | nullable                                        |
| `total_params_b`             | `numeric`     | nullable — total parameters in billions                        |
| `active_params_b`            | `numeric`     | nullable — active params for MoE models                        |
| `params_provenance`          | `text`        | nullable                                                       |
| `tokenizer_family_id`        | `text`        | nullable (e.g. `bpe_cl100k`, `bpe_o200k`)                     |
| `alignment_method_id`        | `text`        | nullable (e.g. `rlhf`, `grpo`)                                |
| `primary_usecase_id`         | `text`        | NOT NULL, default `'generalist'`, CHECK in `('generalist', 'code', 'domain', 'image_generation')` |
| `quality_tier_id`            | `text`        | NOT NULL, default `'standard'`, CHECK in `('frontier', 'efficient', 'standard')` |
| `primary_modality_id`        | `text`        | NOT NULL, default `'text'`, CHECK in `('text', 'vision_input', 'image_output')` |
| `license_id`                 | `text`        | NOT NULL, default `'proprietary'`, CHECK in `('open_weight', 'proprietary')` |
| `tags`                       | `text`        | nullable — space-separated hierarchical tags (`category.tag_name`) |
| `reference_score_status`     | `text`        | NOT NULL, default `'unmeasured'`, CHECK in `('measured', 'unmeasured', 'not_applicable')` |
| `released_at`                | `date`        | nullable                                                       |
| `deprecated_at`              | `date`        | nullable                                                       |
| `scheduled_retirement_at`    | `date`        | nullable                                                       |
| `onboarded_at`               | `timestamptz` | nullable — when the model was imported                         |
| `tpm`                        | `integer`     | nullable — tokens per minute rate limit                        |
| `rpm`                        | `integer`     | nullable — requests per minute rate limit                      |
| `metadata`                   | `jsonb`       | NOT NULL, default `'{}'` — extended fields (LiteLLM-native pricing, cache pricing, etc.) |
| `created_at`                 | `timestamptz` | NOT NULL, default `<now>`                                      |
| `updated_at`                 | `timestamptz` | NOT NULL, default `<now>`                                      |

Indexes:

- `snapshots_family` on `(model_family_id)`.
- `snapshots_publisher` on `(publisher_id)`.
- `snapshots_canonical` on `(canonical_snapshot_name)`.
- `snapshots_usecase_quality` on `(primary_usecase_id, quality_tier_id)` WHERE
  `is_current = true`.

**Design decision: `metadata` JSONB column.** The `ModelInfo` interface
from polls has ~30 LiteLLM-native fields (prompt cache pricing, extended
input/output pricing, specialized pricing, extended capabilities). These
are rarely queried and change format. They live in `metadata` rather than
as typed columns. The ~30 identity/capability/pricing/performance columns
above are the ones that filtering and presets actually use.

#### Table: `model_aliases`

Pointer names that resolve to snapshots (e.g. `gpt-4o` → `gpt-4o-2024-11-20`).

| Column                     | Type      | Constraints                                     |
|----------------------------|-----------|-------------------------------------------------|
| `id`                       | `text`    | PRIMARY KEY (e.g. `gpt-4o`)                      |
| `model_family_id`          | `text`    | NOT NULL, FK → `model_families(id)`              |
| `publisher_id`             | `text`    | NOT NULL, FK → `publishers(id)`                  |
| `display_name`             | `text`    | NOT NULL                                         |
| `is_moving_alias`          | `boolean` | NOT NULL, default `false`                        |
| `current_snapshot_id`      | `text`    | NOT NULL, FK → `snapshots(id)`                   |
| `is_real_alias`            | `boolean` | NOT NULL, default `false` — true = alias resolves to a distinct snapshot; false = alias name is the endpoint name itself |
| `is_active`                | `boolean` | NOT NULL, default `true`                         |
| `created_at`               | `timestamptz` | NOT NULL, default `<now>`                    |
| `updated_at`               | `timestamptz` | NOT NULL, default `<now>`                    |

**Denormalization invariant:** `publisher_id` and `model_family_id` on
`model_aliases` MUST equal the corresponding columns on the snapshot
referenced by `current_snapshot_id`. These are materialized for query
performance (the catalog is read-heavy; avoiding a join on every alias
lookup is worth the storage).

#### Table: `variants`

The comparison unit: a model reached via a specific access technology and
capability profile. This is what callers actually invoke. The composite
`model_id` encodes `access_technology::serving_provider::publisher::snapshot`.
Columns `publisher_id`, `model_family_id`, and `model_alias_id` are
denormalized from the snapshot/alias for the same read-performance reason
as `model_aliases`. The invariant: these MUST equal the values derivable
from `snapshot_id` via joins.

| Column                  | Type      | Constraints                                          |
|-------------------------|-----------|------------------------------------------------------|
| `id`                    | `text`    | PRIMARY KEY (callable_variant_id)                    |
| `model_id`              | `text`    | NOT NULL — composite `access_tech::serving::pub::snapshot` |
| `access_technology_id`  | `text`    | NOT NULL, FK → `access_technologies(id)`             |
| `serving_provider_id`   | `text`    | NOT NULL, FK → `serving_providers(id)`               |
| `publisher_id`          | `text`    | NOT NULL, FK → `publishers(id)`                      |
| `model_family_id`       | `text`    | NOT NULL, FK → `model_families(id)`                  |
| `model_alias_id`        | `text`    | nullable, FK → `model_aliases(id)`                   |
| `snapshot_id`           | `text`    | NOT NULL, FK → `snapshots(id)`                       |
| `capability_profile_id` | `text`    | NOT NULL, FK → `capability_profiles(id)`             |
| `tools_mode_id`         | `text`    | NOT NULL, CHECK in `('native', 'none')`              |
| `reasoning_mode_id`     | `text`    | NOT NULL, CHECK in `('always', 'optional', 'none')`  |
| `search_mode_id`        | `text`    | NOT NULL, CHECK in `('always', 'optional', 'auto', 'none')` |
| `deployment_id`         | `text`    | nullable, FK → `deployments(id)`                     |
| `is_active`             | `boolean` | NOT NULL, default `true`                             |
| `created_at`            | `timestamptz` | NOT NULL, default `<now>`                        |
| `updated_at`            | `timestamptz` | NOT NULL, default `<now>`                        |

Indexes:

- `variants_snapshot` on `(snapshot_id)`.
- `variants_access_tech` on `(access_technology_id)`.
- `variants_model_id` on `(model_id)`.
- `variants_active` on `(is_active)` WHERE `is_active = true`.

#### Table: `deployments` (deferred from v1)

Gateway deployment configurations — how to reach a provider's API. In v1,
deployment config (API base URLs, timeouts, retries) lives in worker
configuration and environment variables. A `deployments` table will be
added when the routing layer needs a structured directory of gateway
endpoints. The `variants` table includes a nullable `deployment_id` FK
for forward-compatibility.

### 2.4 Worker pool table

#### Table: `workers`

Maps worker specialists to the providers and models they serve.

| Column              | Type          | Constraints                                           |
|---------------------|---------------|-------------------------------------------------------|
| `id`                | `uuid`        | PRIMARY KEY, default `<server-generated>`              |
| `specialist_id`     | `uuid`        | NOT NULL, UNIQUE — FK to account.specialists           |
| `name`              | `text`        | NOT NULL — human-readable label                        |
| `provider`          | `text`        | NOT NULL — target provider (e.g. `openrouter`, `openai`) |
| `model_patterns`    | `jsonb`       | NOT NULL — array of glob patterns (e.g. `["claude-*", "gpt-*"]`) |
| `capacity`          | `integer`     | NOT NULL, default `1` — max concurrent jobs            |
| `status`            | `text`        | NOT NULL, default `'active'`, CHECK in `('active', 'unhealthy', 'disabled')` |
| `last_heartbeat_at` | `timestamptz` | nullable — last time a job heartbeat was observed       |
| `config`            | `jsonb`       | NOT NULL, default `'{}'` — provider-specific config     |
| `created_at`        | `timestamptz` | NOT NULL, default `<now>`                              |
| `updated_at`        | `timestamptz` | NOT NULL, default `<now>`                              |

Indexes:

- `workers_specialist` UNIQUE on `(specialist_id)`.
- `workers_provider` on `(provider)` WHERE `status = 'active'`.

**`model_patterns` uses glob matching.** When resolving a model to a worker,
the service matches the requested model ID against each worker's patterns.
Patterns support `*` wildcards (e.g. `claude-*` matches `claude-sonnet-4`,
`claude-opus-4`). A model may match multiple workers; the service returns
all matching active workers.

---

## 3. Environment configuration

| Variable                  | Required | Default                 | Purpose                                                                  |
|---------------------------|----------|-------------------------|--------------------------------------------------------------------------|
| `DATABASE_URL`            | yes      | —                       | Postgres connection (`models` role).                                     |
| `ACCOUNT_BASE_URL`        | yes      | —                       | Origin of the account service for delegated writes (§1.2) and the unknown-user login redirect (§4.4). |
| `ACCOUNT_API_KEY`         | yes      | —                       | Bearer layer for account service-to-service calls (auth.md §6).          |
| `ACCOUNT_INTERNAL_SECRET` | no       | —                       | HMAC layer for gated account writes (auth.md §6.1). Without it, gated writes fail (§1.2) and key touches are skipped; bearer auth still works. |
| `ELOQUENT_API_KEY`        | yes      | —                       | Master key for admin routes and service-to-service callers.              |
| `AUTH0_DOMAIN`            | yes      | —                       | Auth0 tenant domain for OIDC login (§4.4).                               |
| `AUTH0_CLIENT_ID`         | yes      | —                       | Auth0 application client id (§4.4).                                      |
| `AUTH0_CLIENT_SECRET`     | yes      | —                       | Auth0 application client secret (§4.4).                                  |
| `AUTH0_SECRET`            | yes      | —                       | iron-webcrypto seal secret for session cookies (§4.4).                   |
| `APP_BASE_URL`            | no       | `http://localhost:3000` | Public origin (used in surfaces config, OIDC redirect URIs, and CORS).   |
| `PORT`                    | no       | `3000`                  | HTTP listen port.                                                        |
| `NODE_ENV`                | no       | `development`           | Production mode gates logging format and `Secure` cookie flags (§4.4).   |

Env var names are frozen — the shared auth module takes them as inputs
(auth.md §8); renaming deploy `.env` keys is out of scope.

**Hardcoded constants (not env vars in v1):**

| Constant               | Value      | Purpose                                              |
|------------------------|------------|------------------------------------------------------|
| `CACHE_TTL_MS`         | `3600000`  | In-memory cache TTL for registry queries (1 hour).   |
| `MAX_PAGE_SIZE`        | `500`      | Maximum models returned per list request.            |
| `DEFAULT_PAGE_SIZE`    | `100`      | Default models returned per list request.            |
| `PRESET_TARGET_SIZE`   | `20`       | Default `targetSize` for ad-hoc tag queries (named presets define their own). |

---

## 4. Authentication

Auth is provided by the shared platform module **`eloquentsurfaces/auth`**
per `lib/surfaces/spec/auth.md`. Models hosts no auth implementation of
its own — no hand-rolled bearer middleware, no Auth0/OIDC routes, no
session sealing, no web-gate SQL, no bespoke account HTTP client. This
section specifies only the models-specific *configuration* of the module
and the models-specific contracts layered on it.

### 4.1 Bearer-key validation

One `KeyValidator` instance (auth.md §3.1–§3.2) is shared by the API
middleware (§4.2) and the web gate (§4.6). Configuration:

| Option                     | Value                                            |
|----------------------------|--------------------------------------------------|
| `db`                       | the service's Postgres client                    |
| `schema`                   | `"account"` (cross-schema SELECT grant, §1.2)    |
| `masterKey`                | `ELOQUENT_API_KEY`                               |
| `masterCallerSpecialistId` | unset — master resolves with `specialistId: null`|
| `cacheTtlMs`               | unset (no cache)                                 |
| `onValidKey`               | `accountClient.touchLastUsed(keyHash)` (§4.5)    |

Validation semantics are the module's (auth.md §3.2): `eqk-` prefix
guard rejects non-platform tokens **without any DB query**; one
LEFT-JOIN lookup means **service keys (`specialist_id IS NULL`)
validate**; every failure gate (no row, revoked, expired, specialist
disabled, owner disabled) collapses to a single null with no reason
leakage; the master key short-circuits via exact string equality before
the DB (unset/empty master key means no bypass exists).

### 4.2 API middleware and auth context

`createAuthMiddleware(validator)` in required mode guards `/api/*`. On
success it sets the single `eqAuth` context value (auth.md §3.3); route
handlers read it ONLY through `getAuth(c)`, which yields the module's
`AuthResult` (`specialistId`, `email`, `isMaster`, `isOwner`, `method`).
The legacy per-request context keys `specialistId` / `isOwner` /
`isMaster` are retired — no models code sets or reads them.

Auth failures return exactly two 401 bodies:

| Condition                                            | Status | Body                                       |
|------------------------------------------------------|--------|--------------------------------------------|
| Missing or malformed `Authorization` header          | 401    | `{"error": "Authentication required"}`     |
| Presented token invalid/revoked/expired/disabled     | 401    | `{"error": "Invalid or revoked API key"}`  |

### 4.3 Authorization

- **Read** (`GET /api/models`, `GET /api/presets`, etc.): requires any
  valid bearer token — service keys included. Model metadata is not
  per-owner; all authenticated callers see the same catalog.
- **Write** (`POST /api/models`, `PATCH /api/models/:id`, admin
  endpoints — all deferred to v2, §8): `requireMaster`, a models-local
  middleware built on `getAuth(c)?.isMaster`. Non-master callers get
  `403 {"error": "Master key required"}`.
- **Worker management** (`POST /api/workers`, etc.): requires owner —
  `getAuth(c)?.isOwner`. The master AuthResult carries `isOwner: true`,
  so the master key passes owner checks. The caller's identity for
  ownership writes is `getAuth(c)?.specialistId`. Only owner-level
  specialists (`owner_id IS NULL`) can create workers; they own the
  resulting worker specialist because account's agent provisioning sets
  the new specialist's `owner_id` to the caller.

### 4.4 OIDC login and sealed sessions

`createOidcAuth` (auth.md §4) mounted publicly (login must be reachable
unauthenticated). Configuration:

| Option              | Value                                                  |
|---------------------|--------------------------------------------------------|
| `cookieName`        | `"eq_models_session"`                                  |
| `auth0Domain`       | `AUTH0_DOMAIN`                                         |
| `auth0ClientId`     | `AUTH0_CLIENT_ID`                                      |
| `auth0ClientSecret` | `AUTH0_CLIENT_SECRET`                                  |
| `sealSecret`        | `AUTH0_SECRET`                                         |
| `appBaseUrl`        | `APP_BASE_URL`                                         |
| `defaultRedirect`   | `"/app/"`                                              |
| `secureCookies`     | `NODE_ENV === "production"`                            |
| `e2eTestMode`       | never enabled in models                                |
| `logger`            | the service logger (structured JSON, never `console.*`)|
| `onVerifiedIdentity`| the SELECT-or-redirect rule below                      |
| `onSessionCreated`  | `autoWhitelistOwner` (surfaces hook, fire-and-forget)  |

The mounted routes and their behavior (state cookie, token exchange,
JWKS verification, sealing contract, cookie flags, append semantics)
are the module's — auth.md §4.2–§4.4. Models adds nothing. The OIDC
fetch (token exchange + JWKS) is injectable so tests can stand in for
Auth0; production always uses the global `fetch`.

**Identity rule (SELECT-or-redirect).** `onVerifiedIdentity` resolves
the verified ID-token claims with one read:

```sql
SELECT id, email FROM account.specialists
WHERE auth0_user_id = <claims.sub>
  AND owner_id IS NULL
  AND disabled_at IS NULL
LIMIT 1
```

- **Hit** → session `{ specialistId: <row.id>, auth0UserId: <claims.sub>,
  email: <claims.email ?? row.email>, name?, picture? }` (sealed into
  `eq_models_session`).
- **Miss** (no row, agent-level row, or disabled) →
  `{ redirect: ACCOUNT_BASE_URL + "/api/auth/login" }` — the callback
  302s there **without setting a session cookie**. Models never
  provisions specialists at login; account owns sign-up.

### 4.5 last_used_at delegation

Models never writes `account.api_keys` (the SELECT-only grant rejects
it; the pre-adoption middleware's inline `UPDATE` was dead code). The
validator's `onValidKey` hook calls `AccountClient.touchLastUsed`
(auth.md §6.3): debounced per key hash (60 s default), fire-and-forget
gated `POST /api/keys/touch`. A failed or unconfigured touch never
fails a request — without `ACCOUNT_INTERNAL_SECRET` the touch is
silently skipped.

### 4.6 Web gate

`createWebGate` (auth.md §5) guards the HTML shells, sharing the §4.1
validator instance:

| Option          | Value                              |
|-----------------|------------------------------------|
| `validator`     | the §4.1 instance (shared)         |
| `sessionSecret` | `AUTH0_SECRET`                     |
| `cookieName`    | `"eq_models_session"`              |
| `gatedPaths`    | `["/", "/app", "/app/"]` (default) |
| `loginPath`     | `"/api/auth/login"` (default)      |

Order per the module: non-gated paths pass through; valid Bearer
(including the master key and service keys — gate parity with §4.1);
valid sealed session cookie; otherwise
`302 /api/auth/login?returnTo=<encodeURIComponent(path)>`.

### 4.7 Adoption-time behavior changes

These auth.md §9 changes apply to models (everything else is
bug-for-bug compatible with the pre-adoption code):

1. Service keys (`specialist_id IS NULL`) now validate (LEFT JOIN
   replaced the INNER JOIN).
2. Auth failures no longer leak the reason — all collapse to the two
   §4.2 bodies.
3. Non-`eqk-` bearer tokens are rejected without a DB query.
4. `last_used_at` becomes accurate (within the debounce window) via the
   delegated touch (§4.5); the dead direct `UPDATE` is gone.
5. The web gate accepts the master key (and service keys) wherever the
   API middleware does.
6. Auth paths log structured JSON via the injected logger instead of
   `console.error`.

### 4.8 Request logging

`createModelsApp` mounts `installHonoLogging` (from `eloquentsurfaces/hono`)
before all routes, using the service logger (`createLogger({ service: "models" })`
unless a `logger` is injected). Each request emits one structured `http_request`
JSON line and sets an `X-Request-Id` response header; logs are pino-to-stdout,
collected by the Docker journald driver (no remote log shipping). The
unhandled-error handler and auth paths log via the same injected logger, never
`console.*` (§4.7).

---

## 5. Model registry

### 5.1 Model identity

Every callable model has a composite identity:

```
model_id = access_technology_id::serving_provider_id::publisher_id::snapshot_id
callable_variant_id = model_id+capability_profile_id
```

Example: `direct_openai::openai::openai::gpt-4o-2024-11-20+tools`

- **Snapshot**: a versioned model endpoint (e.g. `gpt-4o-2024-11-20`).
- **Alias**: a pointer name that resolves to a snapshot (e.g. `gpt-4o`).
  Moving aliases shift between snapshots over time.
- **Variant**: a snapshot + capability profile. The same snapshot may
  appear as multiple variants (base, tools, tools_reasoning, etc.).

### 5.2 Capability modes

Three orthogonal capability dimensions, each with fulfillment modes:

| Dimension   | Modes                                  | Meaning                                    |
|-------------|----------------------------------------|--------------------------------------------|
| `tools`     | `native`, `none`                       | Can the model accept tool definitions?     |
| `reasoning` | `always`, `optional`, `none`           | Does the model produce reasoning traces?   |
| `search`    | `always`, `optional`, `auto`, `none`   | Can the model search the web?              |

The 8 capability profiles are the Cartesian combinations of these three
dimensions that actually exist in practice.

### 5.3 Tags

Tags are space-separated hierarchical strings in `category.tag_name` format.
Two sources:

**Curated tags** (stored in the snapshot's `tags` column):
- `usecase.generalist`, `usecase.code`, `usecase.domain`
- `quality.frontier`, `quality.efficient`
- `modality.multimodal`, `modality.image_gen`
- `context.long` (>= 128k tokens)
- `license.open_weight`

**Auto-derived tags** (computed at query time, not stored):
- `provider.<id>`, `publisher.<id>`, `arch.<adg_code>`
- `pricing.free`, `pricing.budget`, `pricing.standard`, `pricing.premium`
  (from blended cost thresholds)
- `route.direct`, `route.marketplace` (from access technology)
- `context.ultra` (>= 1M tokens)
- `speed.ultra`, `speed.fast`, `speed.average`, `speed.slow` (from throughput)

Auto-derived tags are computed by the API layer and included in query
responses. They are not persisted to avoid staleness.

### 5.4 The ModelInfo response shape

API responses for model detail return a flat object matching the `ModelInfo`
interface from `lib/polls/src/lib/model-registry.ts`. This is the canonical
wire format that all consumers (polls, complete, agents) expect. The service
assembles it by joining across snapshots, variants, aliases, and dimension
tables, then computing auto-derived tags and blended pricing.

Key fields in the response (organized by category):

**Identity:** `id` (variant ID), `managed_by`, `model_alias_id`,
`snapshot_model_id`, `access_technology_id`, `serving_provider_id`,
`publisher_id`, `model_family_id`, `capability_profile_id`.

(`schema_setting_name` was a LiteLLM-internal field. It is omitted from
the models service response. Consumers that previously read it should
treat its absence as expected.)

**Capability modes:** `tools_mode_id`, `reasoning_mode_id`, `search_mode_id`.

**Catalog capabilities:** `supports_function_calling`, `supports_reasoning`,
`supports_web_search`.

**Context window:** `max_input_tokens`, `max_output_tokens`.

**Pricing:** `input_cost_per_token`, `output_cost_per_token`,
`reference_blended_price`.

**Performance:** `median_latency_ms`, `median_ttfb_ms`, `onboarded_at`,
`reference_intelligence_score`, `reference_tokens_per_second`,
`reference_time_to_first_chunk_in_seconds`.

**Lifecycle:** `released_at`, `deprecated_at`, `scheduled_retirement_at`.

**Architecture:** `architecture_group_id`, `total_params_b`, `active_params_b`,
`tokenizer_family_id`, `alignment_method_id`.

**Classification:** `primary_usecase_id`, `quality_tier_id`,
`primary_modality_id`, `license_id`, `tags`, `reference_score_status`.

---

## 6. Presets and filtering

### 6.1 PresetCriteria

A structured filter specification. Presets define criteria; the service
applies them to the model catalog and returns the filtered set.

| Field                        | Type         | Purpose                                        |
|------------------------------|--------------|-------------------------------------------------|
| `usecase`                    | `text or text[]` | Filter by `primary_usecase_id` (single or array for IN match) |
| `qualityTier`                | `text`       | Filter by `quality_tier_id`                     |
| `license`                    | `text`       | Filter by `license_id`                          |
| `modality`                   | `text`       | Filter by `primary_modality_id`                 |
| `maxBlendedCostPerMillion`   | `numeric`    | Cost ceiling (3:1 input:output blend)           |
| `maxLatencyMs`               | `integer`    | Latency ceiling (lenient: only filters if measured) |
| `minContextTokens`           | `integer`    | Minimum `context_window_tokens`                 |
| `tagQuery`                   | `object`     | `{ required?: string[], anyOf?: string[] }`     |
| `rank`                       | `text`       | Sort order: `intelligence_desc`, `cost_asc`, `latency_asc`, `context_desc` |
| `diverseArchitectures`       | `boolean`    | Keep one model per `architecture_group_id`      |
| `targetSize`                 | `integer`    | Hard cap on returned models (required)          |

### 6.2 Preset groups

Presets live in code, not in the database. They change infrequently and are
tightly coupled to the filtering logic. The service exports a
`PRESET_GROUPS` constant.

16 named groups migrated from `lib/polls/src/lib/dial/presets.ts`:

| Name                    | Description                                          |
|-------------------------|------------------------------------------------------|
| `broad`                 | Wide net across usecases, architecturally diverse    |
| `fast`                  | Low latency, efficient tier preferred                |
| `strong`                | Frontier generalists, ranked by intelligence         |
| `frontier_generalist`   | Frontier quality + generalist usecase                |
| `efficient_generalist`  | Efficient tier + generalist                          |
| `open_code`             | Open-weight code models                              |
| `long_context_generalist` | >= 128k context, generalist                        |
| `multimodal_frontier`   | Frontier + vision input                              |
| `fast_and_cheap`        | Budget pricing, low latency                          |
| `budget`                | Cheapest models                                      |
| `generalist`            | Generalist usecase, any tier                         |
| `code`                  | Code usecase, any tier                               |
| `frontier`              | Frontier tier, any usecase                           |
| `efficient`             | Efficient tier, any usecase                          |
| `multimodal`            | Vision input models                                  |
| `open_weight`           | Open-weight license                                  |

### 6.3 Filter pipeline

Pure, deterministic, no I/O. Given a `PresetCriteria` and a model list:

1. **Filter** — apply hard filters (usecase, quality tier, license, modality,
   cost ceiling, latency ceiling, context minimum, tag query).
2. **Deduplicate** — group by `canonical_snapshot_name`, keep cheapest per
   group (tie-break by output cost).
3. **Rank** — sort by the specified rank dimension.
4. **Diversify** — if `diverseArchitectures`, keep one model per
   `architecture_group_id` (prefer models with better tag overlap if
   `tagQuery` specified).
5. **Cap** — `slice(0, targetSize)`.

### 6.4 Ad-hoc tag queries

Callers can also query by raw tag string. The syntax is space-separated
tokens for AND logic, pipe-separated within a token for OR logic:

```
"quality.frontier usecase.generalist"
→ { required: ["quality.frontier", "usecase.generalist"] }

"pricing.budget|pricing.free usecase.generalist"
→ { required: ["usecase.generalist"], anyOf: ["pricing.budget", "pricing.free"] }
```

---

## 7. Worker pool

### 7.1 Purpose

The models service stores the mapping from models to workers. Complete's
job board (§5.4-§5.7 of `lib/jobs/spec/SPEC.md`) provides the
pull-based claim/heartbeat/deliver/release protocol. Models provides the
directory: which worker specialist can serve which models.

### 7.2 Worker provisioning

`POST /api/workers` — auth: owner.

```json
{
  "name": "OpenRouter universal worker",
  "provider": "openrouter",
  "model_patterns": ["claude-*", "gpt-*", "gemini-*"],
  "capacity": 5,
  "config": {}
}
```

Behavior:

1. Validate inputs.
2. Call `AccountClient.createAgentSpecialist({ ownerId: <caller
   specialistId>, label: <name> })` — the gated (bearer + HMAC)
   `POST /api/specialists/agent` per auth.md §6. The new worker's
   `specialist_id` is `specialist.id` from account's response.
3. Insert a `workers` row with that `specialist_id`.
4. Return `201` with `{ id, specialist_id, name, provider, model_patterns }`.

If the account call fails (`AccountClientError` — including the
synchronous missing-`ACCOUNT_INTERNAL_SECRET` refusal), respond
`502 {"error": "account service unavailable"}` and insert nothing.
The master key passes the owner check but carries no `specialistId`,
so account rejects the provision — surfaced as the same `502`.

The worker process uses the API key from account to poll complete's
`POST /v1/jobs/claim`. The models service does not run workers — it stores
their configuration.

### 7.3 Model-to-worker routing

`GET /api/models/:id/workers` — auth: any valid bearer.

Returns the list of active workers whose `model_patterns` match the
requested model ID. Each result includes `specialist_id`, `provider`,
`capacity`, and `status`.

Callers (or complete) use this to resolve which `specialist_id` to include
in a job submission.

### 7.4 Worker health (deferred from v1)

Worker health tracking is deferred. The `last_heartbeat_at` and `status`
columns exist in the schema for forward-compatibility, but the models
service does not actively monitor workers in v1. Workers default to
`status = 'active'`. Operators decommission unhealthy workers manually
via `DELETE /api/workers/:id`.

Post-v1, health tracking requires a defined integration point — either
a callback route on models that workers call alongside complete's
heartbeat, or a scheduled poll of complete's audit trail. The mechanism
will be specified when implemented.

### 7.5 Worker decommission

`DELETE /api/workers/:id` — auth: owner.

1. Set `status = 'disabled'`.
2. Call `AccountClient.disableSpecialist(<worker specialist_id>)` — the
   gated (bearer + HMAC) `POST /api/specialists/:id/disable` per
   auth.md §6.
3. Return `204`.

If the account call fails (`AccountClientError`), respond
`502 {"error": "account service unavailable"}`. The worker row may
already be marked disabled; the operation is idempotent and retry-safe.

---

## 8. Discovery pipeline

### 8.1 Purpose

Replaces the `er discover` command from `eloquentregistry`. Fetches model
lists from provider APIs, generates model definitions, and imports them
into the database.

### 8.2 Design decision: admin API route, not scheduled agent

The discovery pipeline runs as an admin-only API route (`POST /api/admin/discover`),
not as a scheduled agent. Reasons:

- Discovery is operator-initiated (runs a few times per month when providers
  release new models). A cron schedule would be wasteful.
- The models service already has the database connection and schema knowledge.
  Routing through agents would add a dependency loop.
- Admin routes are master-key gated, so the operator controls when discovery
  runs.

### 8.3 Discovery flow

> **Status: deferred to v2.** Discovery is not implemented in the initial
> release. The operator seeds data via `POST /api/admin/seed` or direct
> SQL inserts.

`POST /api/admin/discover` — auth: master key.

```json
{
  "provider": "openai",
  "dry_run": false
}
```

1. Call the provider's model list API (e.g. `GET https://api.openai.com/v1/models`).
2. Parse the response into snapshot candidates.
3. Match candidates against existing snapshots — identify new models.
4. For new models, generate `snapshots`, `variants`, and `model_aliases`
   rows using the dimension tables and naming conventions from the registry.
5. If `dry_run`, return the candidates without inserting.
6. Otherwise, upsert into the database and return a summary.

Provider API keys for discovery are passed in the request body or read
from the service's environment (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, etc.).

### 8.4 Seed import

> **Status: deferred to v2.** Seed import reads YAML files from
> `lib/models/seed/` but the YAML schema and import logic are not yet
> implemented. Use direct SQL inserts for initial data loading.

`POST /api/admin/seed` — auth: master key.

Reads YAML registry files and inserts all dimension tables, model
families, snapshots, aliases, and variants into the database. This is a
one-time migration from the `eloquentregistry` YAML files.

**Bundling strategy:** The seed YAML files are copied into
`lib/models/seed/` at build time (a one-time `cp -r` from the
`eloquentregistry` repo before it is archived). The seed endpoint reads
from this directory. The seed data is committed to the monorepo and
versioned alongside the service code. Post-import, the seed files remain
as a reference but are not re-read at runtime.

---

## 9. HTTP surface

All routes are under `/api` (except health and discovery endpoints).
Responses are JSON. Errors are `{"error": "<message>"}`.

| Code  | Meaning                                                                       |
|-------|-------------------------------------------------------------------------------|
| `200` | Success.                                                                      |
| `201` | Created.                                                                      |
| `204` | Success, no body.                                                             |
| `400` | Validation failure.                                                           |
| `401` | Auth failure.                                                                 |
| `403` | Not permitted.                                                                |
| `404` | Not found (or not permitted to see).                                          |
| `422` | Semantically rejected (e.g. invalid preset, unknown provider for discovery).  |
| `502` | Upstream failure (account write failed §7.2/§7.5, or provider API unreachable during discovery). |

### Read tools

The routes in this group observe state and have no side effects. Their
backing functions are read tools: sibling services may import them and
call them in-process against the shared Postgres — cross-schema grants
are SELECT-only, so the database itself enforces read-only access.
Route numbering is preserved from the pre-reorganization layout so
existing cross-references remain valid.

### 9.1 `GET /health`

Unauthenticated. Returns `{ status, service, db, timestamp }`.

**Contract (matches the jobs `/health` platform precedent):**

- `db` — `"ok"` when the `SELECT 1` probe succeeds; `"error"` when it throws.
- `status` — `"ok"` when `db` is `"ok"`; `"degraded"` when `db` is `"error"`.
- HTTP status — **200** when `status` is `"ok"`; **503** when `status` is `"degraded"`.

Load balancers and Docker health-checks rely on the 503 to pull the
container from rotation when Postgres is unreachable.

### 9.2 `GET /api/models` — list/filter

Auth: any valid bearer.

Query parameters:

| Parameter          | Type     | Default   | Purpose                                        |
|--------------------|----------|-----------|-------------------------------------------------|
| `publisher`        | `text`   | —         | Filter by publisher ID                          |
| `family`           | `text`   | —         | Filter by model family ID                       |
| `usecase`          | `text`   | —         | Filter by primary usecase                       |
| `quality_tier`     | `text`   | —         | Filter by quality tier                          |
| `license`          | `text`   | —         | Filter by license                               |
| `modality`         | `text`   | —         | Filter by modality                              |
| `capability`       | `text`   | —         | Filter by capability profile ID                 |
| `tags`             | `text`   | —         | Tag query string (space/pipe syntax, §6.4)      |
| `search`           | `text`   | —         | Full-text search across name, alias, publisher  |
| `current_only`     | `boolean`| `true`    | Only current snapshots                          |
| `active_only`      | `boolean`| `true`    | Only active variants                            |
| `limit`            | `integer`| `100`     | Page size (max 500)                             |
| `offset`           | `integer`| `0`       | Pagination offset                               |
| `sort`             | `text`   | `name`    | Sort field: `name`, `cost`, `latency`, `intelligence`, `context` |
| `order`            | `text`   | `asc`     | Sort direction: `asc`, `desc`                   |

Response: `{ count, models: ModelInfo[] }`.

### 9.3 `GET /api/models/:id` — detail

Auth: any valid bearer. Looks up by variant ID, snapshot ID, or alias ID.
Returns a single `ModelInfo` object with all fields populated.

### 9.4 `GET /api/models/:id/workers` — worker routing

Auth: any valid bearer. Returns active workers matching the model.
Response: `{ workers: [{ id, specialist_id, name, provider, capacity, status }] }`.

### 9.5 `GET /api/presets` — list preset groups

Auth: any valid bearer. Returns metadata for all named presets with
resolved model counts.

Response:

```json
{
  "groups": {
    "broad": { "description": "...", "model_count": 10 },
    "fast": { "description": "...", "model_count": 10 }
  },
  "tag_categories": {
    "usecase": ["generalist", "code", "domain"],
    "quality": ["frontier", "efficient"]
  }
}
```

### 9.6 `GET /api/presets/:name` — resolve preset

Auth: any valid bearer. Resolves a named preset or ad-hoc tag query to
a filtered model list.

**Resolution rules (applied in order):**

1. If `:name` matches a known preset group (§6.2), resolve it as that
   named preset and return `200`.
2. If `:name` is an ad-hoc tag expression where **every space-separated
   token is in `category.tag` dotted form** (per §5.3), resolve it as
   a tag query and return `200`. The `description` field is set to
   `"Ad-hoc query: <name>"`.
3. Otherwise — a bare word that is neither a known preset name nor a
   fully dotted tag expression — return **`422`**
   `{"error": "Invalid preset: <name>"}`. Typos and unknown preset
   names fail loud rather than silently returning zero results.

Ad-hoc tag query syntax follows §6.4: space-separated tokens for AND
logic, pipe-separated within a token for OR logic. **Every token must
be in `category.tag` form.** A bare word with no dot is not a valid
ad-hoc token and is rejected with 422.

Response:

```json
{
  "preset": "fast",
  "description": "Low latency, efficient tier preferred",
  "criteria": { ... },
  "model_count": 10,
  "models": [{ "id": "...", "alias": "...", "publisher": "...", "tags": "..." }]
}
```

### 9.7 `GET /api/workers` — list workers

Auth: owner. Returns workers owned by the caller.

### 9.9 `GET /api/workers/:id` — worker detail

Auth: owner of the worker.

### Mutate tools

The routes in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 9.8 `POST /api/workers` — create worker

Auth: owner. See §7.2.

### 9.10 `PATCH /api/workers/:id` — update worker

Auth: owner. Mutable fields: `name`, `model_patterns`, `capacity`, `config`.

### 9.11 `DELETE /api/workers/:id` — decommission worker

Auth: owner. See §7.5.

### 9.12 `POST /api/admin/discover` — run discovery

> **Status: deferred to v2.** Discovery is not implemented in the initial
> release. The operator seeds data via `POST /api/admin/seed` or direct
> SQL inserts.

Auth: master key. See §8.3.

### 9.13 `POST /api/admin/seed` — seed import

> **Status: deferred to v2.** Seed import reads YAML files from
> `lib/models/seed/` but the YAML schema and import logic are not yet
> implemented. Use direct SQL inserts for initial data loading.

Auth: master key. See §8.4.


---

## 10. Backend tool catalog

> **Status: deferred.** The backend handler map is empty in v1
> (`EMPTY_BACKEND`). Tools will be registered when the surfaces
> integration is deepened.

One tool per API route, same auth and semantics. Tools are auto-registered
with `lib/surfaces` via the backend's handler map, grouped by access
pattern:

### 10.1 Read tools

Read tools observe state and have no side effects; sibling services may
import the backing functions and call them in-process against the shared
Postgres (cross-schema grants are SELECT-only, so the database enforces
read-only access).

`list_models`, `get_model`, `list_presets`, `resolve_preset`,
`list_workers`, `get_worker`, `get_model_workers`.

### 10.2 Mutate tools

Mutate tools effect state and are only legitimately reachable through
this service's HTTP boundary (auth, audit); anything outside the
container — including sibling services — must call them over HTTP, never
by import.

`create_worker`, `update_worker`, `delete_worker`.

---

## 11. Surfaces (delegated to `eloquentsurfaces`)

Mirror of `lib/agents/spec/SPEC.md` §9. The service registers
`builtinSurfaces` from `eloquentsurfaces`, supplies a `ServiceProfile`
(§12) and two prebuilt distributions (`web/agent`, `web/human`).

| Face  | Path                | How it's mounted                                     |
|-------|---------------------|------------------------------------------------------|
| agent | `GET /`             | `eloquentsurfaces` distribution mechanism            |
| API   | `GET /api/*`        | Hono route handlers (§9)                             |
| human | `GET /app`, `/app/*`| `@hono/node-server/serve-static`                     |

Web auth gate is the shared `eloquentsurfaces/auth` web gate configured
per §4.6: OAuth for browsers, Bearer bypass for automation (master and
service keys included). Discovery endpoints and static assets are public.

**Principal bridging.** The surfaces mount passes
`principalFromAuth` (auth.md §7) as `resolvePrincipal` — the anonymous
stub is retired. `surface_activation` events carry the caller's
specialist id (or `"master"` for the master key); unauthenticated
surface hits resolve as `anonymous`.

---

## 12. ServiceProfile

```ts
const modelsServiceProfile: ServiceProfile = {
  coreClaim: "AI model registry and metadata catalog",
  tagline: "The source of truth for what models exist, what they cost, and which workers serve them.",
  summary:
    "Query, filter, and describe AI models from every supported provider. " +
    "Structured presets select models by usecase, quality, cost, latency, " +
    "and architecture diversity. Worker routing maps model requests to the " +
    "specialist that can fulfill them.",
  useWhen: [
    "You need to know what AI models are available and their capabilities.",
    "You need to select models by cost, latency, quality, or capability.",
    "You need to resolve a model name to the worker specialist that serves it.",
    "You need structured preset groups for model selection in polls or agents.",
  ],
  doNotUseWhen: [
    "You need to actually call a model (use complete for inference dispatch).",
    "You need to manage API keys or billing (use account).",
    "You need to run scheduled scripts (use agents).",
  ],
  inputs: [
    "Model IDs, alias names, or filter criteria.",
    "Preset names for structured model selection.",
    "Worker configuration for model-to-specialist mapping.",
  ],
  outputs: [
    "Model metadata (capabilities, pricing, performance, lifecycle).",
    "Filtered model lists from preset or ad-hoc queries.",
    "Worker specialist IDs for model routing.",
  ],
  decisionRule:
    "Choose this service when you need to discover, query, or filter AI " +
    "models — or when you need to know which worker can serve a model.",
  endpoint: "GET /api/models",
};
```

---

## 13. Web surfaces

Two browser-reachable interfaces, split by path. Design authority lives
in `./web-agent.md` and `./web-human.md` respectively. Both follow the
conventions from `lib/account/spec/web-agent.md` and
`lib/account/spec/web-human.md` (no build step, no framework, semantic
HTML, accessible, plain ESM + inline CSS).

- **Agent console** at `GET /`: model catalog browser, preset resolver,
  worker pool viewer. Spec: `./web-agent.md`.
- **Human dashboard** at `GET /app/`: same data, human design system,
  Strategy 2 hybrid steering. Richer presentation with sortable tables,
  cost comparison views, capability badges. Spec: `./web-human.md`.

---

## 14. Implementation status

Implemented and deployed (`models.eloquentanalytics.com`); auth is the
shared `eloquentsurfaces/auth` module per §4. Discovery and seed import
remain deferred to v2 (§8). The original build sequence, for the record:

1. Database schema (dimension tables, snapshots, variants, aliases,
   deployments, workers).
2. ServiceModule (`lib/models/src/service.ts`).
3. API routes (model CRUD, presets, workers, registry, discovery).
4. Seed import (YAML → Postgres).
5. Filter pipeline (PresetCriteria, tag queries, deduplication).
6. Worker routing (model → specialist mapping).
7. Web surfaces (agent console, human dashboard).
8. Docker/Caddy (`ELOQUENT_SERVICE=models`, `models.eloquentanalytics.com`).
9. Sibling service migration (complete proxy, polls delegation, LiteLLM removal).

---

## 15. References

- `lib/surfaces/spec/auth.md` — the platform auth module models adopts
  (§4 here is configuration of it).
- `lib/account/spec/SPEC.md` — identity, API keys, billing, specialist
  hierarchy.
- `lib/jobs/spec/SPEC.md` — worker pull protocol (§5.4-§5.7), bearer
  resolution.
- `lib/agents/spec/SPEC.md` — ServiceModule pattern, account integration
  boundary.
- `lib/polls/src/lib/model-registry.ts` — `ModelInfo` interface (target
  wire format).
- `lib/polls/src/lib/dial/presets.ts` — `PresetCriteria`, preset groups
  (migration source).
- `lib/jobs/src/worker-sdk.ts` — worker SDK
  (claim/heartbeat/deliver/release).
- `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md` — agents + workers
  roadmap.
- `dev/SERVICE_ACTIVATION.md` — `ServiceModule` contract, three-face
  routing.
- `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md` — agent-facing web design.
- `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` — human-facing web design.
- `db/bootstrap.sql` — schema provisioning, role grants.
- `lib/models/seed/` — YAML registry seed data (imported from the
  archived `eloquentregistry` repo).
