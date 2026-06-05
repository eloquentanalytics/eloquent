# Account Library Specification

Language-neutral specification for the `account` service in the Eloquent monorepo.
This document describes what the service *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `account` service owns identity, API-key issuance, and billing for the
platform. It is the single source of truth for:

- Who a specialist is (identity records keyed by an external auth identifier or
  a wallet address).
- Which API keys are valid right now (hash-lookup auth on the hot path).
- The link between a specialist and their Stripe customer + metered
  subscription.
- Recording usage as Stripe meter events and granting credits (paid or
  promotional) on deposits.
- Stripe webhook intake (signed) with idempotent processing.

It is delivered both as:
1. A standalone HTTP service (its own port, its own database role).
2. An importable library: other services can call its tool handlers
   directly (in-process) instead of going over HTTP.

---

## 2. Database ownership

The service owns the `account` schema in a shared Postgres database.

### 2.1 Provisioning (out of scope for this lib, documented for context)

- A separate bootstrap step creates a Postgres login role named `account`, a
  schema named `account` owned by that role, and sets the role's `search_path`
  so unqualified table names resolve to the `account` schema first.
- This library connects as the `account` role. It must NOT attempt schema or
  role creation itself; it only creates tables within its own schema.

### 2.2 Tables owned

All tables live in the `account` schema. All `id` columns are UUIDs generated
server-side with `gen_random_uuid()`. All timestamp columns are
`timestamptz` and default to `now()` where indicated.

The DDL must be idempotent (`CREATE TABLE IF NOT EXISTS`) and is executed once
at service boot.

#### Table: `specialists`

The canonical identity record.

| Column                   | Type          | Constraints                                      |
|--------------------------|---------------|--------------------------------------------------|
| `id`                     | `uuid`        | PRIMARY KEY, default `gen_random_uuid()`         |
| `auth0_user_id`          | `text`        | UNIQUE, NOT NULL                                 |
| `email`                  | `text`        | NOT NULL                                         |
| `role`                   | `text`        | NOT NULL, default `'user'`                       |
| `stripe_customer_id`     | `text`        | UNIQUE (nullable)                                |
| `stripe_subscription_id` | `text`        | UNIQUE (nullable)                                |
| `wallet_address`         | `text`        | UNIQUE (nullable), stored lowercased             |
| `created_at`             | `timestamptz` | NOT NULL, default `now()`                        |
| `updated_at`             | `timestamptz` | NOT NULL, default `now()` (advanced on UPDATE)   |

Notes:
- `auth0_user_id` is a synthetic identifier; it is the platform-wide unique
  handle for the specialist. For wallet-only users it is
  `wallet|<lowercased-address>`. For provisioned (admin-issued) users it is
  `provisioned|<label>`. For Auth0 users it is the Auth0 subject claim.
- `role` is application-level (e.g. `user`, `admin`). The auth middleware
  treats `admin` as elevated.
- Email for a wallet-only specialist is synthesised as
  `<lowercased-address>@wallet.eloquentpoll.com`.

#### Table: `api_keys`

Hashed API keys. The plaintext is shown to the caller exactly once at creation;
storage is hash-only.

| Column          | Type          | Constraints                                      |
|-----------------|---------------|--------------------------------------------------|
| `id`            | `uuid`        | PRIMARY KEY, default `gen_random_uuid()`         |
| `specialist_id` | `uuid`        | FOREIGN KEY → `specialists(id)`, nullable        |
| `key_hash`      | `text`        | UNIQUE, NOT NULL — SHA-256 hex of plaintext      |
| `key_prefix`    | `text`        | NOT NULL — first 8 chars of plaintext (display)  |
| `label`         | `text`        | NOT NULL, default `''`                           |
| `last_used_at`  | `timestamptz` | nullable                                         |
| `revoked_at`    | `timestamptz` | nullable                                         |
| `created_at`    | `timestamptz` | NOT NULL, default `now()`                        |

Notes:
- A row with `specialist_id IS NULL` is a "service key" (no human owner,
  admin-issued for service-to-service traffic).
- "Revoked" means `revoked_at IS NOT NULL`. Lookups treat revoked rows as
  invalid; rows are never deleted.
- `last_used_at` is updated on each successful auth resolution as a
  best-effort, fire-and-forget write (errors are swallowed).

#### Table: `processed_events`

Idempotency ledger for Stripe webhooks.

| Column         | Type          | Constraints                              |
|----------------|---------------|------------------------------------------|
| `id`           | `uuid`        | PRIMARY KEY, default `gen_random_uuid()` |
| `event_id`     | `text`        | UNIQUE, NOT NULL — the Stripe event ID   |
| `event_type`   | `text`        | NOT NULL                                 |
| `processed_at` | `timestamptz` | NOT NULL, default `now()`                |

Notes:
- The webhook handler INSERTs the row *before* doing work. A duplicate Stripe
  delivery violates the UNIQUE constraint (Postgres SQLSTATE `23505`) and is
  treated as a successful no-op.
- If the downstream side effect (e.g. Stripe credit grant) fails, the handler
  must roll the ledger row back (DELETE by `event_id`) so a retry can attempt
  it again.

### 2.3 Cross-schema reads (read-only access granted to siblings)

Other services (`polls`, `complete`) are granted SELECT on
`account.specialists` and `account.api_keys` so they can resolve API keys
in-process on the hot path. The `account` service is also granted SELECT on
sibling schemas for migration / cross-reference reporting. These grants are
configured at the database level — this library does not manage them.

---

## 3. Configuration

The service reads configuration from process environment variables. In
non-production it should load a `.env.local` file colocated with the service.

Required (service refuses to boot without them):
- `DATABASE_URL` — Postgres connection string for the `account` role.
- `STRIPE_SECRET_KEY` — Stripe API key.
- `STRIPE_WEBHOOK_SECRET` — Stripe webhook signing secret.

Optional (with defaults):
- `STRIPE_METER_ID` (default `""`) — Stripe billing meter ID used for usage
  reporting.
- `STRIPE_PRICE_ID` (default `""`) — Price ID for the metered subscription
  created per customer.
- `SERVICE_FEE_RATE` (default `0.10`) — fraction of a deposit that represents
  the platform's service fee; the credit granted to the user is
  `floor(amount_total / (1 + service_fee_rate))`.
- `NODE_ENV` (default `development`).
- `PORT` (default `3000`).

The Stripe client is pinned to a specific API version (latest acacia as of
authoring). Implementations should pin their own equivalent.

---

## 4. Cryptographic conventions

API key plaintext format:
- New keys: `eqk-` followed by 32 random bytes encoded as **base64url** (no
  padding).
- Legacy keys (still honoured on read): prefix `ep_k_` followed by the legacy
  payload.

Hashing: SHA-256 of the UTF-8 plaintext, lower-case hex digest. Stored as
`api_keys.key_hash`.

Display prefix: the first 8 characters of the plaintext (e.g. `eqk-AbCd`).
Stored as `api_keys.key_prefix` so a user can recognise a key after the fact.

Verification: a bearer token is considered "shaped like one of our keys" iff
it starts with `eqk-` or `ep_k_`. Anything else is rejected before a database
round-trip.

Random bytes must come from a cryptographically secure source.

---

## 5. Authentication & authorization

### 5.1 Bearer-token middleware

Applied to every route under `/api/specialists/*`, `/api/keys`,
`/api/keys/*`, `/api/billing/*` (but NOT to `/health` or the webhook route).

For each request:
1. Read the `Authorization` header. If absent or not starting with `Bearer `,
   respond `401 {"error":"Authentication required"}`.
2. Strip the `Bearer ` prefix. If the remainder is empty, respond `401`.
3. Run the API-key lookup (see §5.2). If it returns null, respond
   `401 {"error":"Invalid or revoked API key"}`.
4. Otherwise attach to the request-scoped context:
   - `specialistId` (UUID or null for service keys)
   - `role` (text or null)
   - `isAdmin` (boolean — true iff `role == "admin"`)

### 5.2 API-key lookup (hot path)

Given a bearer token string:
1. Reject if it doesn't have a known prefix (§4).
2. Compute the SHA-256 hex hash.
3. SELECT from `api_keys` JOIN `specialists` (LEFT JOIN — service keys have
   no specialist) WHERE `key_hash = :hash` LIMIT 1.
4. If no row, return null.
5. If `revoked_at IS NOT NULL`, return null.
6. Schedule a best-effort UPDATE setting `last_used_at = now()` for the key
   ID. Failures are swallowed; do not block the response on this.
7. Return `{ specialistId, email, role }` (any of which may be null).

### 5.3 Authorization helpers

- `requireAdmin` — proceed iff `isAdmin == true`, else `403
  {"error":"Admin access required"}`.
- `requireOwnerOrAdmin` — proceed iff `isAdmin == true` OR the route's `:id`
  param equals the resolved `specialistId`; else `403 {"error":"Access
  denied"}`.

---

## 6. HTTP API

All responses are JSON. Errors are `{"error": "<message>"}` with the indicated
status. A global error handler logs and returns `500 {"error":"Internal server
error"}`; logs are single-line JSON with fields
`{timestamp, level:"error", service:"account", error, stack}`.

Mount order matters because the webhook route must NOT be behind the bearer
middleware (it authenticates by Stripe signature instead).

### 6.1 Health

`GET /health` — public, no auth.

Response: `200 {"status":"ok","service":"account","db":"ok"|"error","timestamp":<ISO>}`.

The DB check is `SELECT 1`. A failed DB check still returns 200 with
`db:"error"`; readiness logic is the caller's responsibility.

### 6.2 Specialists

`POST /api/specialists` — admin only.

Body: `{"auth0_user_id": <text>, "email": <text>}`. Both required (else 400).

Behavior: upsert by `auth0_user_id`. If the row exists, update `email` and
`updated_at = now()`. Otherwise insert a new row.

Response: `200` (existing) or `201` (new) with
`{"specialist": <Specialist>, "is_new": <bool>}`.

---

`POST /api/specialists/wallet` — admin only.

Body: `{"address": <text>}`. Required (else 400).

Behavior: create a wallet-only specialist. Normalize the address to lowercase.
Insert into `specialists` with:
- `auth0_user_id = "wallet|" + normalized`
- `email = normalized + "@wallet.eloquentpoll.com"`
- `wallet_address = normalized`

Immediately also create one API key for the new specialist with label
`"default"`.

Response: `201 {"specialist": <Specialist>, "api_key": <plaintext>,
"api_key_warning": "Store this key securely. It will not be shown again."}`.

---

`POST /api/specialists/provision` — admin only.

Body: `{"label": <text>, "email": <text>, "credit_cents"?: <int>}`.

Behavior:
1. Treat `auth0_user_id = "provisioned|" + label` as the dedupe key.
2. If a specialist with that ID already exists, issue a new API key (label =
   the provided `label`); do not modify the existing row. `is_new = false`.
3. Otherwise insert a new specialist with that synthetic ID + email, and issue
   a new API key. `is_new = true`.
4. If `credit_cents > 0` is supplied: ensure a Stripe customer (§7.1) for the
   specialist, then create a paid credit grant for `credit_cents` with
   idempotency key `"provision-" + specialist.id + "-" + <unix-ms-now>`.

Response: `201 {"specialist", "api_key", "api_key_warning", "is_new",
"credit_granted_cents"}`.

---

`GET /api/specialists/:id` — owner or admin.

Response: `200 {"specialist": <Specialist>}` or `404 {"error":"Specialist not
found"}`.

#### Specialist representation (JSON)

Field names are **camelCase** in JSON responses (a deliberate mapping from the
snake_case columns).

```
{
  "id":                   <uuid>,
  "auth0UserId":          <text>,
  "email":                <text>,
  "role":                 <text>,
  "stripeCustomerId":     <text|null>,
  "stripeSubscriptionId": <text|null>,
  "walletAddress":        <text|null>,
  "createdAt":            <ISO-8601 timestamp>,
  "updatedAt":            <ISO-8601 timestamp>
}
```

### 6.3 Keys

`POST /api/specialists/:id/keys` — owner or admin.

Body: `{"label"?: <text>}`. If present, trimmed and truncated to 64 chars;
otherwise stored as `""`.

Response: `201 {"id", "key": <plaintext>, "key_prefix", "label",
"created_at", "warning": "Store this key securely. It will not be shown
again."}`.

---

`GET /api/specialists/:id/keys` — owner or admin.

Response: `200 [<ApiKeyRecord>, ...]` (all keys for the specialist, including
revoked, newest first). The plaintext is NEVER returned here.

---

`DELETE /api/specialists/:id/keys/:keyId` — owner or admin.

Behavior: UPDATE the key row setting `revoked_at = now()` only if it matches
the keyId AND the specialist AND is not already revoked. If no row was
updated, return `404 {"error":"Key not found or already revoked"}`.

Response: `200 {"revoked": true}`.

---

`POST /api/keys` — admin only.

Same shape as the specialist-scoped variant, but `specialist_id = NULL`
(service key). Response shape identical.

---

`GET /api/keys` — admin only.

Lists all service keys (rows where `specialist_id IS NULL`), newest first.

#### ApiKeyRecord representation (JSON)

```
{
  "id":           <uuid>,
  "specialistId": <uuid|null>,
  "keyPrefix":    <text>,
  "label":        <text>,
  "lastUsedAt":   <ISO timestamp|null>,
  "revokedAt":    <ISO timestamp|null>,
  "createdAt":    <ISO timestamp>
}
```

### 6.4 Billing

`POST /api/billing/ensure-customer` — admin only.

Body: `{"specialist_id": <uuid>, "email": <text>}`. Both required (else 400).

Behavior: see §7.1 (idempotent ensure of Stripe customer + subscription).

Response: `200 {"stripe_customer_id": <text>}`.

---

`GET /api/billing/balance/:id` — owner or admin.

Behavior:
1. Look up the specialist. If missing, `404`.
2. If the specialist has no `stripe_customer_id`, respond
   `200 {"balance_cents": 0, "usage_cents": 0}` (do NOT call Stripe).
3. Otherwise compute the effective balance (§7.2).

Response: `200 {"balance_cents": <int>, "balance": "$<dollars>.<cc>",
"usage_cents": <int>}`.

---

`POST /api/billing/meter` — admin only.

Body: `{"stripe_customer_id": <text>, "cost_mills": <int>, "identifier":
<text>}`. All three required and truthy (else 400).

Behavior: §7.3.

Response: `200 {"sent": true}`.

---

`POST /api/billing/credit` — admin only.

Body: `{"stripe_customer_id": <text>, "amount_cents": <int>,
"idempotency_key": <text>, "category"?: "paid"|"promotional"}`. First three
required (else 400). Default category is `"paid"`.

Behavior: §7.4.

Response: `200 {"granted": true}`.

### 6.5 Webhooks

`POST /api/webhooks/stripe` — public, signature-verified.

Steps in order:
1. Read the `stripe-signature` header. If missing, `400 {"error":"Missing
   stripe-signature header"}`.
2. Read the **raw** request body (don't parse JSON yet — Stripe's signature
   covers the literal bytes).
3. Verify the signature against `STRIPE_WEBHOOK_SECRET`. On failure, log and
   `400 {"error":"Invalid signature"}`.
4. Idempotency: INSERT into `processed_events` with `(event_id, event_type)`.
   - On UNIQUE violation (Postgres `23505`), log "Duplicate webhook event
     skipped" and return `200 {"received": true}` (treat as already
     processed).
   - On any other error, rethrow.
5. Dispatch on `event.type`:
   - `"checkout.session.completed"`: only proceed if `payment_status ==
     "paid"`. Otherwise log and break. Compute
     `credit_amount_cents = round(amount_total / (1 + SERVICE_FEE_RATE))`.
     If `credit_amount_cents > 0` and `customer` is set, call the credit
     grant flow with `idempotency_key = session.id`. If the credit grant
     **fails**, DELETE the matching `processed_events` row so retries can
     attempt again, and respond `500 {"error":"Credit grant failed"}`.
   - Any other event type: log "Unhandled webhook event" and proceed.
6. Respond `200 {"received": true}`.

---

## 7. Stripe interactions

All Stripe calls use idempotency keys so that retries don't double-charge or
double-grant. The library is responsible for choosing stable, meaningful
idempotency keys (documented inline below).

### 7.1 Ensure Stripe customer + subscription

Input: `specialistId`, `email`, `stripePriceId`.

1. SELECT `stripe_customer_id`, `stripe_subscription_id` from `specialists`.
2. If both already present, return the customer ID (fast path).
3. If no customer ID, create a Stripe customer with email + metadata
   `{specialist_id}`; idempotency key `"eq-customer-" + specialistId`.
4. If no subscription ID, create a metered Stripe subscription on the
   customer with items `[{price: stripePriceId}]`; idempotency key
   `"eq-subscription-" + customerId`.
5. UPDATE the specialist row with the resolved IDs and `updated_at = now()`.
6. Return the customer ID.

### 7.2 Effective balance

Input: `stripeCustomerId`, `stripeMeterId`.

1. Call Stripe's credit-balance-summary, filtered to
   `applicability_scope.price_type = "metered"`.
2. Extract `balances[0].available_balance.monetary.value`; absolute-value it
   and treat as `balanceCents`.
3. Call Stripe's billing meter event summaries for the meter, customer, over
   `[now - 30d, now]`. Sum `aggregated_value` (in mills) across the
   returned bucket(s). If the meter call throws, treat the sum as 0.
4. Convert mills to cents with **ceiling**: `usageCents = ceil(mills / 10)`.
5. Return `{ balanceCents, usageCents }`.

### 7.3 Send meter event

Input: `stripeCustomerId`, `costMills` (int), `identifier` (string).

Create a Stripe `billing.meterEvents` record with:
- `event_name = "eloquent_usage"`
- `payload = { stripe_customer_id, cost_mills: <as string> }`
- `identifier = <identifier>` (Stripe-side dedupe key)

### 7.4 Create credit grant (idempotent)

Input: `stripeCustomerId`, `amountCents`, `idempotencyKey`, `category` (default
`"paid"`).

1. List existing credit grants for the customer.
2. If any has `metadata.checkout_session_id == idempotencyKey`, return without
   creating (already granted).
3. Otherwise create a credit grant with:
   - `customer`
   - `category` (`"paid"` or `"promotional"`)
   - `amount = { type: "monetary", monetary: { value: amountCents, currency:
     "usd" } }`
   - `applicability_config = { scope: { price_type: "metered" } }`
   - `metadata = { checkout_session_id: idempotencyKey }`

The metadata field is used purely as an out-of-band idempotency check; it does
not have to come from a real checkout session.

---

## 8. Backend tool handlers (in-process API)

For sibling services that import this lib rather than calling it over HTTP,
the library exposes a flat dispatch table keyed by tool name. Each handler
takes a single object of arguments and returns a value (typed per tool).

| Tool                       | Args                                                                                     | Returns                                                  |
|----------------------------|------------------------------------------------------------------------------------------|----------------------------------------------------------|
| `upsert_specialist`        | `{auth0UserId, email}`                                                                   | `{specialist, isNew}`                                    |
| `create_wallet_specialist` | `{address}`                                                                              | `{specialist, apiKey}`                                   |
| `get_specialist`           | `{specialistId}`                                                                         | `Specialist | null`                                      |
| `create_api_key`           | `{specialistId, label?}`                                                                 | `{plaintextKey, id, keyPrefix, label, createdAt}`        |
| `revoke_api_key`           | `{keyId, specialistId?}`                                                                 | `boolean` (true iff a row was revoked)                   |
| `ensure_stripe_customer`   | `{specialistId, email}`                                                                  | `stripeCustomerId: string`                               |
| `get_balance`              | `{stripeCustomerId}`                                                                     | `{balanceCents, usageCents}`                             |
| `send_meter_event`         | `{stripeCustomerId, costMills, identifier}`                                              | `void`                                                   |
| `create_credit_grant`      | `{stripeCustomerId, amountCents, idempotencyKey, category?}`                             | `void`                                                   |

These handlers are thin wrappers around the same internal functions the HTTP
routes call. They MUST share state with the HTTP service (same DB connection,
same Stripe client).

---

## 9. Internal modules

A conformant implementation can organize code however its language prefers,
but the following separation of concerns is recommended and is reflected in
the tool handlers above:

- **Crypto helpers**: generate plaintext keys, hash them, recognize prefixes,
  extract the display prefix.
- **Specialists store**: row↔object mapping; `upsert`, `getById`,
  `getByAuth0Id`, `getByWallet`, `createWalletSpecialist`,
  `provisionSpecialist`.
- **API keys store**: row↔object mapping; `createApiKey`, `createServiceKey`,
  `lookupApiKey` (the hot-path read), `getKeyByHash`, `revokeApiKey`,
  `revokeAllApiKeys`, `listApiKeys`, `listServiceKeys`, `touchLastUsed`.
- **Billing**: the four Stripe operations described in §7.
- **Auth middleware**: §5.
- **Route groups**: health, specialists, keys, billing, webhooks (§6).
- **App factory**: composes the above, given a dependency bundle
  `{db, stripe, stripePriceId, stripeMeterId, stripeWebhookSecret,
  serviceFeeRate}`. Installs the global error handler. Mounts route groups in
  the order: health → webhooks → (auth middleware over `/api/specialists/*`,
  `/api/keys`, `/api/keys/*`, `/api/billing/*`) → authenticated routes.
- **Service entry point**: reads env (§3), constructs the DB client and
  Stripe client (with a pinned API version), runs the DDL once, and builds
  the app.
- **Process entry point**: starts the HTTP server on `PORT` and logs
  `account listening on :<port>`.

---

## 10. Surfaces (catalog)

The library also exports a static catalog of "surfaces" — declarative
descriptions of distinct user-facing interaction patterns the service exposes.
Each surface is a metadata-only record with the following shape:

```
{
  "pattern_id":      <stable kebab/snake_case id>,
  "category":        "standard" | "emerging" | "speculative",
  "user_types":      [ "human" | "coding_agent" | "browser_agent", ... ],
  "description":     <one-line summary>,
  "user_story":      <"As a ___, I ___ so I ___, because ___">,
  "artifacts":       [ <route or event signature>, ... ],
  "detection_rule":  <how to recognize traffic that exercises the surface>,
  "standard_refs":   [ <optional list of RFC / spec IDs> ]
}
```

The exported catalog contains exactly these six entries (order preserved):

1. **`siwe_wallet_auth_surface`** — emerging — Sign-In with Ethereum
   challenge/verify + SIWE-gated key management. Artifacts: `GET
   /api/wallet/challenge`, `POST /api/wallet/verify`, `POST
   /api/wallet/revoke-key`, `POST /api/wallet/rotate-key`.

2. **`x402_deposit_surface`** — emerging — x402 USDC deposit via HTTP 402
   handshake. Artifact: `POST /api/deposit`.

3. **`billing_balance_surface`** — standard — balance/usage queries. Artifact:
   `GET /api/billing/balance/:id`.

4. **`free_trial_credits_surface`** — standard — new users get $1.00 in
   credits on first sign-up. Artifact: implicit during Auth0 callback.

5. **`prepaid_api_key_surface`** — speculative — pre-funded API keys
   (planned). Artifact: planned.

6. **`oauth_discovery_surface`** — emerging — OAuth/OIDC discovery metadata
   (RFC 8414 + RFC 9728 + OpenID Connect Discovery 1.0). Artifacts: `GET
   /.well-known/openid-configuration`, `GET
   /.well-known/oauth-protected-resource`.

The surfaces catalog is data, not behaviour. Implementations expose the same
six records via whatever export mechanism their language idiomatically uses.
Some artifacts named in the catalog (wallet, deposit, well-known) are not
currently implemented as routes in this library; the catalog is a forward-
looking declaration as well as a description.

---

## 11. Logging conventions

- Boot: `account listening on :<port>` to stdout.
- Global error handler emits a single-line JSON object to stderr-equivalent:
  `{timestamp, level:"error", service:"account", error, stack}`.
- Webhook diagnostics use plain `console.log`/`console.error` strings:
  - `"Webhook signature verification failed:"` + cause on 400
  - `` `Duplicate webhook event skipped: ${event.id}` `` on dedupe hit
  - `` `Skipping unpaid session: ${session.id} (status: ${session.payment_status})` ``
  - `` `Credit grant created: ${creditAmountCents} cents for ${customerId}` ``
  - `"Failed to create credit grant:"` + cause
  - `` `Unhandled webhook event: ${event.type}` ``

The shape of these strings is not load-bearing for correctness, but
preserving them helps log-based monitoring continue to work after a rewrite.

---

## 12. Idempotency summary

Single place to find every idempotency boundary:

| Boundary                                | Key                                            | Mechanism                              |
|-----------------------------------------|------------------------------------------------|----------------------------------------|
| Stripe customer creation                | `eq-customer-<specialist_id>`                  | Stripe idempotency header              |
| Stripe subscription creation            | `eq-subscription-<customer_id>`                | Stripe idempotency header              |
| Stripe credit grant                     | `metadata.checkout_session_id` (caller-chosen) | Pre-list scan in code                  |
| Provisioning credit grant               | `provision-<specialist_id>-<unix_ms>`          | Same as above (caller-supplied)        |
| Webhook event processing                | Stripe `event.id`                              | UNIQUE on `processed_events.event_id`  |
| Meter event                             | Caller-supplied `identifier`                   | Stripe-side dedupe                     |

---

## 13. Out of scope

- Provisioning the Postgres role and schema (handled by a shared bootstrap
  step).
- The cross-schema GRANTs that let sibling services read this schema (also
  shared bootstrap).
- The Auth0 sign-up flow that triggers `upsertSpecialist` and the free-trial
  credit grant — those live in the caller; this service exposes the building
  blocks.
- Wallet challenge/verify endpoints, x402 deposit endpoints, and the
  `/.well-known/*` discovery endpoints — they appear in the surfaces catalog
  but are not implemented as routes here yet.
