# Account Library Specification

Language-neutral specification for the `account` service in the Eloquent monorepo.
This document describes what the service *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `account` service owns identity, API-key issuance, and refilling tokens balances for the
platform. It is the single source of truth for:

- Who a specialist is (identity records keyed by an external auth identifier or
  a wallet address).
- Which API keys are valid right now (hash-lookup auth on the hot path).
- The specialist's credit balance and usage history — tracked in this
  service's own database, NOT in Stripe.
- The link between a specialist and their Stripe customer ID, used solely as
  a handle for the actual card-charging flow.
- Stripe webhook intake (signed) with idempotent processing — paid checkouts
  are converted into internal credit grants.

**Stripe is used only for the actual card charge.** We do not delegate credit
tracking, meter aggregation, or balance computation to Stripe. The platform
owns those ledgers so that managed accounts can be funded, debited, and
reconciled without a Stripe round-trip and without coupling our accounting to
a Stripe billing product.

It is delivered both as:
1. A standalone HTTP service (its own port, its own database role).
2. An importable library: other services can call its tool handlers
   directly (in-process) instead of going over HTTP.

---

## 2. Database ownership

The service owns the `account` schema in a shared Postgres deployment in
practice, but the spec treats the store generically. Tables below define a
**data shape**, not DDL: types are conceptual (`uuid` is a 128-bit
identifier; `timestamptz` is an instant on the timeline with timezone
preserved; `bigint` is a signed 64-bit integer; `jsonb` is a nested
structured value; `text` is unbounded Unicode). Constraints (`UNIQUE`,
`FOREIGN KEY`, `NOT NULL`, `CHECK`) name *invariants*; how a particular
store enforces them is its own affair.

All operations in §5–§7 are described in storage-neutral pseudocode rather
than literal SQL. Implementations may use any store, ORM, or query builder
that can preserve the same data shape and operation semantics. Where the
pseudocode says "try to insert; on duplicate key for X, return the existing
row", an implementation translates that to whatever its store calls "unique
violation".

### 2.1 Provisioning (out of scope for this lib, documented for context)

- A separate bootstrap step creates the namespace and the application
  credential that this library connects with. In the canonical Postgres
  deployment that means a role named `account`, a schema named `account`
  owned by that role, and a `search_path` so unqualified table names
  resolve to the right schema first.
- This library connects as the application credential; it must NOT attempt
  to create schemas, roles, or grants — only tables within its own
  namespace.

### 2.2 Tables owned

All tables live in the service's owned namespace. All `id` columns are
generated server-side at insert (any source of unique 128-bit identifiers).
All timestamp columns default to *now* on insert; where indicated they are
also advanced on update. Identifier generation, defaulting, and
table-creation are all idempotent: re-running the bootstrap against an
existing store is a no-op.

#### Table: `specialists`

The canonical identity record.

| Column                   | Type          | Constraints                                      |
|--------------------------|---------------|--------------------------------------------------|
| `id`                     | `uuid`        | PRIMARY KEY, default `<server-generated>`         |
| `owner_id`               | `uuid`        | nullable, FOREIGN KEY → `specialists(id)`        |
| `auth0_user_id`          | `text`        | UNIQUE (when not null), nullable                 |
| `email`                  | `text`        | nullable                                         |
| `stripe_customer_id`     | `text`        | UNIQUE (nullable) — handle for the card charge   |
| `stripe_subscription_id` | `text`        | UNIQUE (nullable) — legacy, unused going forward |
| `wallet_address`         | `text`        | UNIQUE (nullable), stored lowercased             |
| `daily_cap_cents`        | `bigint`      | nullable; UTC-calendar-day spend cap (see §7.3)  |
| `monthly_cap_cents`      | `bigint`      | nullable; UTC-calendar-month spend cap           |
| `lifetime_cap_cents`     | `bigint`      | nullable; cumulative-spend cap                   |
| `disabled_at`            | `timestamptz` | nullable — when set, all keys for this row fail auth |
| `created_at`             | `timestamptz` | NOT NULL, default `<now>`                        |
| `updated_at`             | `timestamptz` | NOT NULL, default `<now>` (re-stamped on update) |

Index: `(owner_id)` to enumerate a given owner's agents quickly.

Notes:

**Owners vs. agents.** A specialist row is one of two kinds, distinguished by
`owner_id`:

- **Owner** (`owner_id IS NULL`): the account holder. Owns the Auth0 ID, the
  email, the Stripe customer, and (if applicable) the wallet address. Pays.
- **Agent** (`owner_id IS NOT NULL`): a delegate acting on the owner's behalf.
  Identity columns (`auth0_user_id`, `email`, `stripe_customer_id`,
  `stripe_subscription_id`, `wallet_address`) are NULL — agents do not have
  their own. Billing, identity, and balance always resolve to the owner.

Only one level of nesting is supported: an agent's `owner_id` must point at a
row whose own `owner_id` is NULL. There are no agents-of-agents. Resolving
the "billing root" of a specialist is therefore: if `owner_id IS NULL`, the
billing root is the row itself; otherwise the billing root is the row
referenced by `owner_id`.

Agent rows are written by the separate `agents` service (see §14). This
service exposes the storage shape and the resolution rules; agent lifecycle,
labelling, and policy live elsewhere.

**Other notes:**
- `auth0_user_id` is a synthetic identifier; it is the platform-wide unique
  handle for an owner. For wallet-only users it is
  `wallet|<lowercased-address>`. For programmatically provisioned users it
  is `provisioned|<label>`. For Auth0 users it is the Auth0 subject claim.
- All specialists are equal. There is no role / admin / privilege concept in
  this service. The owner/agent split is structural, not a permission tier:
  it exists so identity and billing data live in one place instead of being
  duplicated across delegates.
- Email for a wallet-only owner is synthesised as
  `<lowercased-address>@wallet.eloquentpoll.com`.
- `stripe_customer_id` is populated lazily the first time a card charge is
  initiated. `stripe_subscription_id` is retained only to avoid breaking the
  existing UNIQUE index on rows that already have one; new flows do not set
  it.
- The three `*_cap_cents` columns are *per-actor* spend caps, enforced when
  the actor records usage or places a hold (§7.3, §7.5). A `null` cap means
  "no cap of that kind." Caps apply to the row they sit on — an owner's
  caps cap the owner's own spend; each agent has its own caps. There is no
  cascade. The owner of an agent is the only specialist permitted to set
  that agent's caps (§7.8).
- `disabled_at` is a kill switch. When non-null, auth (§5.2) rejects any
  key resolving to this specialist. Disabling an **owner** also locks out
  all of that owner's agents (the agent's `owner_id` chain is checked in
  auth). Rows are never deleted; re-enabling clears `disabled_at`.

#### Table: `api_keys`

Hashed API keys. The plaintext is shown to the caller exactly once at creation;
storage is hash-only.

| Column          | Type          | Constraints                                      |
|-----------------|---------------|--------------------------------------------------|
| `id`            | `uuid`        | PRIMARY KEY, default `<server-generated>`         |
| `specialist_id` | `uuid`        | FOREIGN KEY → `specialists(id)`, nullable        |
| `key_hash`      | `text`        | UNIQUE, NOT NULL — SHA-256 hex of plaintext      |
| `key_prefix`    | `text`        | NOT NULL — first 8 chars of plaintext (display)  |
| `label`         | `text`        | NOT NULL, default `''`                           |
| `last_used_at`  | `timestamptz` | nullable                                         |
| `revoked_at`    | `timestamptz` | nullable                                         |
| `expires_at`    | `timestamptz` | nullable — after this instant the key fails auth |
| `created_at`    | `timestamptz` | NOT NULL, default `<now>`                        |

Notes:
- A row with `specialist_id IS NULL` is a "service key" (no specialist
  owner — used for service-to-service traffic where no human is associated).
- "Revoked" means `revoked_at IS NOT NULL`. "Expired" means `expires_at IS
  NOT NULL AND expires_at <= <now>`. Lookups treat revoked **or** expired
  rows as invalid; rows are never deleted.
- `expires_at` is optional. A key with `expires_at = NULL` lives until
  revoked. Agentic deployments should issue short-lived keys; human
  account-holders typically don't.
- `last_used_at` is updated on each successful auth resolution as a
  best-effort, fire-and-forget write (errors are swallowed).

#### Table: `credit_grants`

The platform's own credit-grant ledger. Replaces Stripe billing credits for
managed accounts. One row per grant; rows are append-only.

| Column            | Type          | Constraints                                                       |
|-------------------|---------------|-------------------------------------------------------------------|
| `id`              | `uuid`        | PRIMARY KEY, default `<server-generated>`                          |
| `specialist_id`   | `uuid`        | NOT NULL, FOREIGN KEY → `specialists(id)`                         |
| `amount_cents`    | `bigint`      | NOT NULL — positive for credits, negative for reversals           |
| `category`        | `text`        | NOT NULL, CHECK (`category IN ('paid', 'promotional', 'reversal')`) |
| `source`          | `text`        | NOT NULL — provenance tag, e.g. `'checkout'`, `'provision'`, `'manual'`, `'welcome'`, `'support_comp'`, `'duplicate_charge'` |
| `idempotency_key` | `text`        | UNIQUE, NOT NULL — caller-supplied dedupe key (see §7.4)          |
| `metadata`        | `jsonb`       | nullable — free-form caller context (e.g. `original_grant_id`, `reason`) |
| `granted_at`      | `timestamptz` | NOT NULL, default `<now>`                                         |
| `expires_at`      | `timestamptz` | nullable — if set, the grant stops counting toward balance after this instant |

Index: `(specialist_id, granted_at DESC)` for balance computation.

Notes:
- Three categories with explicit sign rules:
  - `paid` — originates from a real card charge (Stripe checkout) or
    on-chain settlement (x402). `amount_cents > 0`.
  - `promotional` — issued by the platform (welcome credit, support comp,
    referral bonus). `amount_cents > 0`. No Stripe counterpart.
  - `reversal` — an offsetting entry that withdraws previously-granted
    credit (refund, chargeback, support clawback, accounting correction).
    `amount_cents < 0`. §7.4 must reject mismatched signs.
- "Revoking" a grant is done by inserting a `reversal` row that offsets the
  original — never by deletion or mutation. Reference the original grant
  with `metadata.original_grant_id` if it has one (see §7.4).
- Reversals reduce the effective balance via the same sum used for credits
  (§7.2 step 2), so no special-casing is needed in balance computation.

#### Table: `usage_events`

The platform's own meter. One row per recorded usage event. Rows are
append-only; aggregation happens at read time.

| Column          | Type          | Constraints                                              |
|-----------------|---------------|----------------------------------------------------------|
| `id`            | `uuid`        | PRIMARY KEY, default `<server-generated>`                 |
| `specialist_id` | `uuid`        | NOT NULL, FOREIGN KEY → `specialists(id)`                |
| `cost_mills`    | `bigint`      | NOT NULL, CHECK (`cost_mills >= 0`) — thousandths of a cent |
| `identifier`    | `text`        | UNIQUE, NOT NULL — caller-supplied dedupe key            |
| `recorded_at`   | `timestamptz` | NOT NULL, default `<now>`                                |
| `metadata`      | `jsonb`       | nullable — free-form caller context (poll ID, model, etc.) |

Index: `(specialist_id, recorded_at DESC)` for usage windows.

Notes:
- `cost_mills` is denominated in mills (1 mill = 0.001 cent = 0.00001 USD).
  Sub-cent precision is required because per-call usage can be far below 1¢.
- The UNIQUE on `identifier` is the dedupe boundary — submitting the same
  identifier twice is a no-op on the second insert.
- "Cost cents" (whenever balance/usage is exposed externally in cents) is
  computed as `ceil(sum(cost_mills) / 10)`.

#### Table: `usage_holds`

Pre-authorization reservations against a specialist's balance. A hold
freezes funds (and counts toward caps) for a bounded TTL while a downstream
operation runs; the hold is then either *settled* (becomes a `usage_events`
row, possibly for less than the held amount) or *released* (unblocks the
funds without spending).

| Column              | Type          | Constraints                                                       |
|---------------------|---------------|-------------------------------------------------------------------|
| `id`                | `uuid`        | PRIMARY KEY, default `<server-generated>`                          |
| `specialist_id`     | `uuid`        | NOT NULL, FOREIGN KEY → `specialists(id)`                         |
| `cost_mills`        | `bigint`      | NOT NULL, CHECK (`cost_mills >= 0`) — held amount, in mills       |
| `identifier`        | `text`        | UNIQUE, NOT NULL — caller-supplied dedupe key                     |
| `created_at`        | `timestamptz` | NOT NULL, default `<now>`                                         |
| `expires_at`        | `timestamptz` | NOT NULL — after this instant the hold is treated as released     |
| `settled_event_id`  | `uuid`        | nullable, FOREIGN KEY → `usage_events(id)` — set when settled     |
| `released_at`       | `timestamptz` | nullable — set when released without settling                     |

Index: `(specialist_id, expires_at)` for active-hold scans.

A hold is **active** iff `settled_event_id IS NULL AND released_at IS NULL
AND expires_at > <now>`. Active holds reduce the effective balance (§7.2)
and count toward the actor's spend caps (§7.3). Settled, released, or
expired holds do not.

Notes:
- The `identifier` UNIQUE constraint dedupes hold placement. Re-placing the
  same `identifier` while the original hold is still active is idempotent
  and returns the existing hold (§7.5).
- A settled hold carries `settled_event_id` pointing at the `usage_events`
  row that recorded the actual spend. That event row's `cost_mills` may be
  less than the hold's `cost_mills` (under-spend); the difference is the
  refunded amount.
- Rows are never deleted. Expired holds remain in the table for audit but
  no longer affect balance or caps.

#### Table: `audit_events`

Append-only forensic log of security- and money-significant state changes.
Distinct from `usage_events` (billing) and `processed_events` (Stripe
dedupe). Rows are never updated or deleted.

| Column                 | Type          | Constraints                                                  |
|------------------------|---------------|--------------------------------------------------------------|
| `id`                   | `uuid`        | PRIMARY KEY, default `<server-generated>`                     |
| `event_type`           | `text`        | NOT NULL — see fixed vocabulary below                        |
| `actor_specialist_id`  | `uuid`        | nullable, FOREIGN KEY → `specialists(id)` — the caller       |
| `target_specialist_id` | `uuid`        | nullable, FOREIGN KEY → `specialists(id)` — the subject row  |
| `metadata`             | `jsonb`       | nullable — event-specific context (key_id, grant_id, etc.)   |
| `source_ip`            | `text`        | nullable — caller IP for HTTP-originated events              |
| `created_at`           | `timestamptz` | NOT NULL, default `<now>`                                    |

Indexes: `(target_specialist_id, created_at DESC)`,
`(actor_specialist_id, created_at DESC)`, `(event_type, created_at DESC)`.

**Fixed `event_type` vocabulary** (new types may be added but existing ones
must never be renamed or repurposed):

| `event_type`              | Emitted when                                                                                       | `target_specialist_id`        | `metadata` shape                                                       |
|---------------------------|----------------------------------------------------------------------------------------------------|-------------------------------|------------------------------------------------------------------------|
| `specialist.created`      | Any new row inserted into `specialists`                                                            | the new specialist            | `{kind: "owner"|"agent", source: "auth0"|"wallet"|"provision"|"agent"}` |
| `specialist.disabled`     | `disabled_at` transitions from NULL to non-NULL                                                    | the disabled specialist       | `{reason?: text}`                                                       |
| `specialist.enabled`      | `disabled_at` transitions from non-NULL to NULL                                                    | the re-enabled specialist     | `{reason?: text}`                                                       |
| `key.issued`              | A row is inserted into `api_keys`                                                                  | `specialist_id` of the key    | `{key_id, key_prefix, label, expires_at?: ISO}`                         |
| `key.revoked`             | A row's `revoked_at` is set                                                                        | `specialist_id` of the key    | `{key_id, key_prefix}`                                                  |
| `caps.updated`            | Any `*_cap_cents` column on `specialists` changes                                                  | the affected specialist       | `{before: {...}, after: {...}}`                                         |
| `credit.granted`          | A row is inserted into `credit_grants` (positive amount)                                           | the grant's specialist        | `{grant_id, amount_cents, category, source}`                            |
| `credit.reversed`         | A row is inserted into `credit_grants` with `category = 'reversal'`                                | the grant's specialist        | `{grant_id, amount_cents, source, original_grant_id?}`                  |
| `usage.hold_placed`       | A row is inserted into `usage_holds` (idempotent re-place does NOT re-emit)                        | the hold's billing-root specialist | `{hold_id, identifier, cost_mills, expires_at?: ISO}`               |
| `usage.hold_settled`      | A hold transitions to `settled` and a corresponding row is inserted into `usage_events`            | the hold's billing-root specialist | `{hold_id, event_id, identifier, event_identifier, final_cost_mills, refunded_mills}` |
| `usage.hold_released`     | A hold transitions to `released` (not settled, not expired) via an explicit release                | the hold's billing-root specialist | `{hold_id, already_closed?: boolean}`                              |

Implementations may add more types (e.g. for x402 deposits, agent
disabling) but must keep the above ones intact for cross-version log
parsing.

Audit writes happen in the **same transaction** as the state change they
describe — if the write fails, the state change must roll back. This is
the only "must be transactional with another write" guarantee in the spec
besides the §7.3/§7.5 atomicity requirements.

#### Table: `siwe_nonces`

Single-use challenge nonces for the SIWE (Sign-In With Ethereum) flow
described in §15. One row per outstanding challenge; rows are deleted on
consumption (or by a TTL sweep — `cleanExpiredNonces`).

| Column       | Type          | Constraints                              |
|--------------|---------------|------------------------------------------|
| `nonce`      | `text`        | PRIMARY KEY                              |
| `expires_at` | `timestamptz` | NOT NULL                                 |
| `created_at` | `timestamptz` | NOT NULL, default `<now>`                |

Notes:
- TTL is 5 minutes — `expires_at = <now> + 5min` at insert.
- Verification consumes the nonce via an atomic `DELETE … RETURNING
  expires_at` so two concurrent verify attempts cannot both succeed.
- Rows whose `expires_at` is in the past are stale and should be deleted
  by a periodic sweep (`cleanExpiredNonces`) — they are also rejected on
  verify even if the DELETE happens to match.

#### Table: `processed_events`

Idempotency ledger for Stripe webhooks.

| Column         | Type          | Constraints                              |
|----------------|---------------|------------------------------------------|
| `id`           | `uuid`        | PRIMARY KEY, default `<server-generated>` |
| `event_id`     | `text`        | UNIQUE, NOT NULL — the Stripe event ID   |
| `event_type`   | `text`        | NOT NULL                                 |
| `processed_at` | `timestamptz` | NOT NULL, default `<now>`                |

Notes:
- The webhook handler inserts the row *before* doing work. A duplicate
  Stripe delivery hits the UNIQUE constraint on `event_id` and is treated
  as a successful no-op.
- If the downstream side effect (e.g. crediting the account) fails, the
  handler must remove the matching ledger row (by `event_id`) so a retry can
  attempt it again.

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

Required for the internal-gate routes (§5.4) — without both of these,
calls to `POST /api/billing/ensure-customer`, `POST /api/billing/meter`,
`POST /api/billing/credit`, and `POST /api/specialists/provision` will
fail closed with `503`:
- `ACCOUNT_INTERNAL_IP_ALLOWLIST` — comma-separated list of CIDRs.
  Loopback (`127.0.0.1/32`, `::1/128`) is **not** included implicitly; add
  it explicitly if you want it.
- `ACCOUNT_INTERNAL_SECRET` — HMAC-SHA256 secret used to sign internal
  requests. At least 32 bytes of entropy. Rotated by deploying a new value
  and restarting both sides.

Required for the x402 deposit route (§6.6) — without both, `POST
/api/deposit` returns `503`:
- `X402_FACILITATOR_URL` — base URL of the x402 facilitator that verifies
  and settles payments. Must support `POST /verify` and `POST /settle`
  per the x402 protocol.
- `X402_RECEIVE_ADDRESS` — the on-chain address that receives USDC.

Optional (with defaults):
- `SERVICE_FEE_RATE` (default `0.10`) — fraction of a paid checkout amount
  retained by the platform as service fee. The credit granted to the user is
  `floor(amount_total / (1 + service_fee_rate))` (cents). Applies to both
  the Stripe checkout flow and the x402 deposit flow.
- `X402_NETWORK` (default `"base"`) — chain identifier sent in the x402
  paywall.
- `X402_ASSET` (default `"USDC"`) — asset symbol sent in the paywall. The
  spec assumes 6-decimal USDC; supporting another asset means revisiting the
  decimal arithmetic in §6.6.
- `INTERNAL_CLOCK_SKEW_SECONDS` (default `300`) — accepted clock skew on the
  signed-header timestamp (anti-replay window).
- `INTERNAL_TRUST_PROXY` (default `false`) — if `true`, the source IP is
  read from the right-most entry of the `X-Forwarded-For` header instead of
  the TCP peer. Only enable behind a proxy you control.
- `NODE_ENV` (default `development`).
- `PORT` (default `3000`).

Optional, for SIWE wallet authentication (§15) — defaults derived from
`APP_BASE_URL` mean nothing has to be set explicitly:
- `SIWE_DOMAIN` (default: host of `APP_BASE_URL`) — the EIP-4361 `domain`
  field; what the user is signing in to.
- `SIWE_STATEMENT` (default `"Sign in to Eloquent"`) — the human-readable
  one-liner shown in the wallet sign prompt.
- `SIWE_CHAIN_ID` (default `1`, Ethereum mainnet) — the chain id the
  signature is expected to bind to.

The Stripe client is pinned to a specific API version (latest acacia as of
authoring). Implementations should pin their own equivalent.

`STRIPE_METER_ID` and `STRIPE_PRICE_ID` are intentionally **not** part of
this spec: usage tracking, balance, and credit grants are owned by this
service. Stripe is consulted only for the card-charging Checkout flow.

---

## 4. Cryptographic conventions

API key plaintext format: `eqk-` followed by 32 random bytes encoded as
**base64url** (no padding).

Hashing: SHA-256 of the UTF-8 plaintext, lower-case hex digest. Stored as
`api_keys.key_hash`.

Display prefix: the first 8 characters of the plaintext (e.g. `eqk-AbCd`).
Stored as `api_keys.key_prefix` so a user can recognise a key after the fact.

Verification: a bearer token is considered "shaped like one of our keys" iff
it starts with `eqk-`. Anything else is rejected before a database
round-trip.

Random bytes must come from a cryptographically secure source.

---

## 5. Authentication & authorization

### 5.1 API auth middleware (bearer or session)

Applied to every route under `/api/specialists/*`, `/api/keys`,
`/api/keys/*`, `/api/billing/*` (but NOT to `/health` or the webhook route).

The middleware accepts **either** of two credentials and treats them as
equivalent — programmatic callers carry a bearer; browser shells carry a
sealed session cookie set by the OAuth callback (§13.5).

For each request:
1. If an `Authorization` header is present and starts with `Bearer `:
   - Strip the prefix. If the remainder is empty, respond
     `401 {"error":"Authentication required"}`.
   - Run the API-key lookup (§5.2). If it returns null, respond
     `401 {"error":"Invalid or revoked API key"}`.
   - On success attach `specialistId` to context and `next()`. Bearer
     wins when both are present so an explicit key always overrides any
     stale cookie.
2. Otherwise, if the request carries a sealed `eq_account_session` cookie
   (§13.5):
   - Unseal it with `AUTH0_SECRET`. If unseal fails (tamper, expiry,
     wrong key), fall through to (3).
   - On success attach `specialistId = session.specialistId` to context
     and `next()`.
3. Otherwise, respond `401 {"error":"Authentication required"}`.

The single `401` outcome collapses every rejection reason intentionally;
the auth surface must not disclose *why* a credential failed.

### 5.2 API-key lookup (hot path)

Given a bearer token string:
1. Reject if it doesn't have a known prefix (§4).
2. Compute the SHA-256 hex hash.
3. Look up the `api_keys` row whose `key_hash` matches the computed hash.
   If the row has a `specialist_id`, fetch the linked `specialists` row
   too; service keys have no specialist and skip that fetch.
4. If no row, return null.
5. **Key gates** (any one fails ⇒ return null):
   - `revoked_at` is set.
   - `expires_at` is set and `expires_at <= <now>`.
6. **Specialist gates** (only apply when the key has a `specialist_id`;
   any one fails ⇒ return null):
   - The specialist's `disabled_at` is set.
   - The specialist is an agent (`owner_id IS NOT NULL`) and that owner's
     `disabled_at` is set. (Disabling an owner locks out their agents.)
7. Schedule a best-effort update setting `last_used_at` to *now* on that
   key row. Failures are swallowed; do not block the response on this.
8. Return `{ specialistId, email }` (either may be null — service keys have
   both null).

The single `null` return collapses all rejection reasons into one outcome
intentionally; the auth surface should not disclose *why* a token fails.

### 5.3 Authorization helpers

All authenticated callers are equal. The only authorization beyond "have a
valid bearer token" is ownership of the resource named in the URL.

- `requireOwner` — proceed iff *any* of the following hold; else `403
  {"error":"Access denied"}`:
  1. The route's `:id` param equals the resolved `specialistId` (the caller
     is acting on their own row).
  2. The route's `:id` resolves to a specialist whose `owner_id` equals the
     caller's `specialistId` (an account owner acting on one of their own
     agents).

  An agent calling a route targeted at its owner is not permitted —
  authority flows downward only.

There is no admin / role / privilege concept among specialists. Routes that
operate on someone else's data (recording usage, granting credit,
provisioning, ensuring a Stripe customer for another specialist) sit behind
the **internal gate** (§5.4), not behind a "role" check.

### 5.4 Internal-call gate

A second authorization layer for routes that mutate money or create accounts
on behalf of another specialist. Required for:

- `POST /api/billing/credit`
- `POST /api/billing/meter`
- `POST /api/billing/ensure-customer`
- `POST /api/specialists/provision`

These routes are not safely callable by arbitrary holders of a valid bearer
token, because they let a caller mint credit, charge usage, or fabricate
identities for any specialist. The internal gate is layered **on top of**
the bearer-token middleware (§5.1): the bearer check still runs first (so
the call is attributed to a real specialist or service key), then the
internal gate runs before the route body.

For each gated request, in order:

1. **Source IP check.** Resolve the caller's source IP. By default this is
   the TCP peer IP; if `INTERNAL_TRUST_PROXY=true`, it is the right-most
   entry of `X-Forwarded-For` instead. If the IP is not in any CIDR of
   `ACCOUNT_INTERNAL_IP_ALLOWLIST`, respond `403 {"error":"Internal gate:
   source IP not permitted"}`.
2. **Signed header check.** Read header `X-Account-Internal-Auth`. It must
   parse as `t=<unix-ms>,sig=<hex>` (any order, comma-separated). If the
   header is missing or malformed, respond `403 {"error":"Internal gate:
   missing signature"}`.
3. **Replay window.** Compute `now_ms - t`. If `|now_ms - t| >
   INTERNAL_CLOCK_SKEW_SECONDS * 1000`, respond `403 {"error":"Internal
   gate: stale signature"}`.
4. **Signature verification.** Compute the canonical string:

   ```
   <UPPERCASE-METHOD>\n<request-path>\n<sha256-hex-of-raw-body>\n<t>
   ```

   Compute `HMAC-SHA256(ACCOUNT_INTERNAL_SECRET, canonical)` as lower-case
   hex. Compare to the `sig` value with a constant-time comparison. On
   mismatch, respond `403 {"error":"Internal gate: bad signature"}`.
5. **Configuration check.** If `ACCOUNT_INTERNAL_IP_ALLOWLIST` or
   `ACCOUNT_INTERNAL_SECRET` is unset/empty at boot, the gated routes must
   refuse all requests with `503 {"error":"Internal gate not configured"}`
   regardless of input. The service should log a warning at startup naming
   which env var is missing.

Notes:
- The path used in canonicalisation is the request path including query
  string, but **without** the host. E.g. `/api/billing/credit?foo=1`.
- "Raw body" means the literal bytes received, before JSON parse. Empty
  bodies hash as the SHA-256 of the empty string.
- The signed-header check is in addition to the bearer middleware, not a
  replacement. Internal callers still present a bearer token.
- Failed gate checks should be logged with the failing reason and the
  attempted source IP, but **not** with the bearer token, the signature
  value, or any payload.
- The §8 in-process tool handlers do **not** traverse this gate — they are
  not exposed over HTTP at all. The gate exists only to protect the HTTP
  surface.

---

## 6. HTTP API

All responses are JSON. Errors are `{"error": "<message>"}` with the indicated
status. A global error handler logs and returns `500 {"error":"Internal server
error"}`; logs are single-line JSON with fields
`{timestamp, level:"error", service:"account", error, stack}`.

Mount order matters because the webhook route must NOT be behind the bearer
middleware (it authenticates by Stripe signature instead).

### Read tools

The routes in this group observe state and have no side effects. Their
backing functions are read tools: sibling services may import them and
call them in-process against the shared Postgres — cross-schema grants
are SELECT-only, so the database itself enforces read-only access.
Route numbering and resource-section numbering (6.1–6.6) are preserved
from the pre-reorganization layout so existing cross-references remain
valid; read routes pulled out of 6.2–6.4 appear here without their
resource heading.

### 6.1 Health

`GET /health` — public, no auth.

Response: `200 {"status":"ok","service":"account","db":"ok"|"error","timestamp":<ISO>}`.

The DB check is a trivial connectivity probe (any operation that round-trips
to the store without depending on schema state). A failed DB check still
returns 200 with `db:"error"`; readiness logic is the caller's
responsibility.

`GET /api/specialists/:id` — owner only.

Response: `200 {"specialist": <Specialist>}` or `404 {"error":"Specialist not
found"}`.

#### Specialist representation (JSON)

Field names are **camelCase** in JSON responses (a deliberate mapping from the
snake_case columns).

```
{
  "id":                   <uuid>,
  "ownerId":              <uuid|null>,
  "auth0UserId":          <text|null>,
  "email":                <text|null>,
  "stripeCustomerId":     <text|null>,
  "stripeSubscriptionId": <text|null>,
  "walletAddress":        <text|null>,
  "disabledAt":           <ISO-8601|null>,
  "createdAt":            <ISO-8601 timestamp>,
  "updatedAt":            <ISO-8601 timestamp>
}
```

For owners, `ownerId` is `null` and the identity fields are populated. For
agents, `ownerId` references the owning specialist and the identity fields
are typically `null`. `disabledAt` is non-null iff the row is currently
suspended.

---

`GET /api/specialists/:id/audit` — owner only.

Read the audit log for events whose `actor_specialist_id` or
`target_specialist_id` equals `:id`. Newest first.

Query params:
- `limit` — int, default 50, max 200.
- `before` — ISO-8601 timestamp cursor; return events with `created_at <
  before`. Omit on the first page.
- `event_type` — optional filter, repeatable (`?event_type=key.issued&
  event_type=key.revoked`).

Response: `200 {"events": [<AuditEvent>, ...], "next_before": <ISO|null>}`.
`next_before` is the `created_at` of the last returned row when there are
more pages, else `null`.

`AuditEvent` JSON:

```
{
  "id":                   <uuid>,
  "eventType":            <text>,
  "actorSpecialistId":    <uuid|null>,
  "targetSpecialistId":   <uuid|null>,
  "metadata":             <object|null>,
  "createdAt":            <ISO-8601>
}
```

`source_ip` is intentionally **not** exposed over HTTP — it is stored for
operator forensics but is not part of the owner-facing surface.

---

`GET /api/specialists/:id/keys` — owner only.

Response: `200 [<ApiKeyRecord>, ...]` (all keys for the specialist, including
revoked, newest first). The plaintext is NEVER returned here.

---

`GET /api/keys` — authenticated.

Lists all service keys (rows where `specialist_id IS NULL`), newest first.

---

#### ApiKeyRecord representation (JSON)

```
{
  "id":           <uuid>,
  "specialistId": <uuid|null>,
  "keyPrefix":    <text>,
  "label":        <text>,
  "lastUsedAt":   <ISO timestamp|null>,
  "revokedAt":    <ISO timestamp|null>,
  "expiresAt":    <ISO timestamp|null>,
  "createdAt":    <ISO timestamp>
}
```

---

`GET /api/billing/balance/:id` — owner only.

Behavior:
1. Look up the specialist. If missing, `404`.
2. Compute balance and usage from local tables (§7.2). No Stripe call.

Response: `200 {"balance_cents": <int>, "balance": "$<dollars>.<cc>",
"usage_cents": <int>, "held_cents": <int>}`.

`balance_cents` is *available* spend (already accounts for active holds).
`held_cents` is the currently reserved amount across the account's root +
agents.

### Mutate tools

The routes in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 6.2 Specialists

`POST /api/specialists` — authenticated.

Body: `{"auth0_user_id": <text>, "email": <text>}`. Both required (else 400).

Behavior: upsert by `auth0_user_id`. If the row exists, update its `email`
and re-stamp `updated_at`. Otherwise insert a new row.

Response: `200` (existing) or `201` (new) with
`{"specialist": <Specialist>, "is_new": <bool>}`.

---

`POST /api/specialists/wallet` — authenticated.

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

`POST /api/specialists/provision` — authenticated **+ internal gate (§5.4)**.

Body: `{"label": <text>, "email": <text>, "credit_cents"?: <int>}`.

Behavior:
1. Treat `auth0_user_id = "provisioned|" + label` as the dedupe key.
2. If a specialist with that ID already exists, issue a new API key (label =
   the provided `label`); do not modify the existing row. `is_new = false`.
3. Otherwise insert a new specialist with that synthetic ID + email, and issue
   a new API key. `is_new = true`.
4. If `credit_cents > 0` is supplied: create an internal credit grant
   (§7.4) for `credit_cents` with `category='paid'`, `source='provision'`,
   and idempotency key `"provision-" + specialist.id + "-" + <unix-ms-now>`.
   No Stripe customer is created for this path; provisioning grants are
   not card-funded.

Response: `201 {"specialist", "api_key", "api_key_warning", "is_new",
"credit_granted_cents"}`.

---

`POST /api/specialists/agent` — authenticated **+ internal gate (§5.4)**.

Register a new agent specialist under an existing owner. Called by the
separate `agents` service when it spawns a delegate.

Body: `{"owner_id": <uuid>, "label"?: <text>, "expires_in_seconds"?:
<int>}`. `owner_id` required (else 400). `expires_in_seconds`, if set,
makes the initial API key expire that many seconds from now (default:
no expiry; min 10).

Behavior:
1. Look up the owner specialist. If not found → 404. If the row is itself
   an agent (`owner_id IS NOT NULL`) → `422 {"error":"agents cannot own
   agents"}` (single-level only, §2.2).
2. If the owner is disabled, → `409 {"error":"owner specialist is
   disabled"}`.
3. Insert a new specialist row with `owner_id = <owner_id>`, all identity
   columns `null`, caps `null`.
4. Issue one API key for the new agent (label from body, expiry from
   `expires_in_seconds`).
5. Emit `specialist.created` (kind=`agent`, source=`agent`) and
   `key.issued` audit events (§2.2 `audit_events`).

Response: `201 {"specialist": <Specialist>, "api_key": <plaintext>,
"api_key_warning": "Store this key securely. It will not be shown again."}`.

---

`POST /api/specialists/:id/disable` — gating depends on target:
- If `:id` is an agent (`owner_id IS NOT NULL`): **owner only** — the
  caller's resolved `specialistId` must equal the agent target's
  `owner_id`. An agent cannot disable itself.
- If `:id` is an owner (`owner_id IS NULL`): **internal gate (§5.4)
  only** — owners cannot self-disable via this route; an operator path
  must drive it.

Body: `{"reason"?: <text>}` (free-form, written to the audit event).

Behavior: set `disabled_at = <now>` if currently null; re-stamp
`updated_at`. If already disabled, the call is idempotent (returns 200
with `already: true`). Emit `specialist.disabled` audit event.

Response: `200 {"specialist": <Specialist>, "already": <bool>}`.

---

`POST /api/specialists/:id/enable` — gating mirrors `disable`:
- Agent target: **owner only** — caller's `specialistId` must equal the
  target's `owner_id`.
- Owner target: **internal gate only** (a disabled owner can't authenticate
  to re-enable itself).

Body: `{"reason"?: <text>}`.

Behavior: clear `disabled_at` if currently non-null; re-stamp `updated_at`.
Idempotent if already enabled. Emit `specialist.enabled` audit event.

Response: `200 {"specialist": <Specialist>, "already": <bool>}`.

### 6.3 Keys

`POST /api/specialists/:id/keys` — owner only.

Body: `{"label"?: <text>, "expires_in_seconds"?: <int>}`. `label`, if
present, is trimmed and truncated to 64 chars; otherwise stored as `""`.
`expires_in_seconds`, if present, must be ≥ 10; the new row's `expires_at`
is set to `<now> + expires_in_seconds * 1s`. Omit for a non-expiring key.

Emits `key.issued` audit event.

Response: `201 {"id", "key": <plaintext>, "key_prefix", "label",
"expires_at": <ISO|null>, "created_at", "warning": "Store this key
securely. It will not be shown again."}`.

---

`DELETE /api/specialists/:id/keys/:keyId` — owner only.

Behavior: set the key row's `revoked_at` to *now*, but only if the row
matches the keyId, belongs to the specialist, and is not already revoked.
If no row was modified, return `404 {"error":"Key not found or already
revoked"}`. Emits `key.revoked` audit event.

Response: `200 {"revoked": true}`.

---

`POST /api/keys` — authenticated.

Same shape as the specialist-scoped variant (including `expires_in_seconds`),
but `specialist_id = NULL` (service key). Response shape identical. Service
keys also emit `key.issued` with `actor_specialist_id` and
`target_specialist_id` both null.

---

`DELETE /api/keys/:id` — authenticated.

Revokes a **service key** (row where `specialist_id IS NULL`) by id: sets
`revoked_at` to *now* iff the row matches the id, is a service key, and is
not already revoked. Specialist-owned keys are NOT revocable through this
route (use the specialist-scoped variant) — a specialist key id here
returns 404 indistinguishably from a missing id. Emits `key.revoked`
(actor and target both null, as for service-key issuance).

Response: `200 {"revoked": true}` | `404 {"error":"Key not found or
already revoked"}`.

Added for the surfaces auth module (eloquentsurfaces/auth spec §6.4):
complete's service-key rotation previously called this path when it did
not exist.

---

`POST /api/keys/lookup` — authenticated **+ internal gate (§5.4)**.

The single service-to-service key-validation endpoint. It makes account
the sole owner of API-key validation: sibling services present a bearer
token here and receive the validation verdict, instead of running their
own cross-schema `SELECT account.api_keys` (decision 0001 hot-path
exception, now being retired). It is a **mutate tool** — on a hit it
fires the same fire-and-forget `last_used_at` touch §5.2 step 7 performs,
which is a state effect — so it lives in the Mutate tools group and is
HTTP-only for callers outside this container.

Body: `{"key": <plaintext bearer token>}` (required string, else 400).

Why the plaintext key and not its hash: account already receives plaintext
keys on the mint (§6.3 issue) and own-bearer-auth (§5.1) paths, so plaintext
over the localhost internal channel is not a new exposure; and validation
*is* hashing — the prefix guard and SHA-256 (§4, §5.2 steps 1–2) belong to
account, the validation owner. Accepting a precomputed hash would force every
caller to re-implement account's prefix/hash conventions and would defeat the
prefix-reject fast path. (Contrast `POST /api/keys/touch` below, whose caller
has already validated and only holds the hash.)

Behavior: run the §5.2 hot-path lookup against the presented `key`. This
performs steps 1–7 of §5.2 verbatim, **including step 7's best-effort
`last_used_at` touch** — account performs the touch itself, so adopting
this endpoint lets a sibling drop both its direct SELECT *and* its
separate touch call. The touch is fire-and-forget: it MUST NOT add latency
to the response and MUST NOT couple the response's success to the touch's
success (a failed touch still returns the hit).

- **Hit** (§5.2 returned a result): `200` with the validation result:

  ```
  {
    "valid":        true,
    "specialistId": <uuid|null>,   // null for service keys
    "email":        <text|null>,   // null for service keys
    "isOwner":      <bool>,        // specialistId set AND owner_id null
    "keyId":        <uuid>,
    "keyPrefix":    <text>
  }
  ```

  These are exactly the fields a sibling validator derives from its direct
  SELECT today (the surfaces `createKeyValidator` `AuthResult`: `specialistId`,
  `email`, `isOwner`; plus the key's `id`/`prefix` for logging/attribution).
  `isMaster` and `method` are **not** returned: the master-key bypass is a
  pure caller-side string-equality short-circuit that never reaches account
  (§3.2 of eloquentsurfaces/auth), and `method` is the caller's framing of
  how it authenticated, not a property of the looked-up key.

- **Miss** (§5.2 returned null — unknown prefix, no row, revoked, expired,
  or disabled specialist/owner): `404 {"valid": false}`. The single 404
  collapses every rejection reason exactly as §5.2's single null does — the
  endpoint never discloses *why* a token failed. This 404 is the *looked-up
  key* being invalid; it is distinguishable from the **calling service's own**
  auth failing, which surfaces as `401` (bearer middleware) or `403`
  (internal gate §5.4) *before* the route body runs.

No audit event — a lookup is observation plus the operational
`last_used_at` telemetry, not an authority change.

The internal gate (IP allowlist + HMAC, §5.4) is required because this
endpoint confirms key validity and maps keys to specialists — it is the
same sensitivity class as `POST /api/keys/touch`, and is gated identically.

---

`POST /api/keys/touch` — authenticated **+ internal gate (§5.4)**.

> **Status: deprecated-pending-migration.** This route is the
> touch-only half of what `POST /api/keys/lookup` now does in one call.
> Once sibling services adopt `lookup` (their validation hit performs the
> touch for them), `touch` has no remaining caller and collapses into
> `lookup`. It is **retained, not removed** — repointing the siblings is a
> separate follow-up; the standalone touch path keeps working until that
> lands.

Body: `{"key_hash": <sha256 hex>}` (required, else 400).

Behavior: `UPDATE api_keys SET last_used_at = now() WHERE key_hash = …`.
Idempotent and intentionally oblivious: an unknown hash still returns
200 (the caller learns nothing about key existence from this route).
No audit event — `last_used_at` is operational telemetry, not an
authority change.

This is the delegation target for sibling services' `last_used_at`
touches (decision 0001): their roles hold SELECT-only on
`account.api_keys`, so the write happens here. Callers debounce
client-side (eloquentsurfaces/auth spec §6.3); the gate (IP allowlist +
HMAC) bounds the blast radius of the unauthenticated-by-bearer-standards
write.

Response: `200 {"touched": true}`.

### 6.4 Billing

`POST /api/billing/ensure-customer` — authenticated **+ internal gate (§5.4)**.

Body: `{"specialist_id": <uuid>, "email": <text>}`. Both required (else 400).

Behavior: see §7.1 (idempotent ensure of Stripe customer; **no** subscription
is created). This is only needed when a card charge is about to happen; it is
not a prerequisite for issuing credits or recording usage.

Response: `200 {"stripe_customer_id": <text>}`.

---

`POST /api/checkout` — authenticated.

Served by the **`stripe_checkout_surface`** federated surface (`lib/surfaces`),
not by a hand-rolled route in this library. The surface dispatches the
in-process **`create_checkout_session`** tool handler (§8). The
`createAccountApp` adapter merges `specialistId` from the authenticated
principal into the args (the request body, which carries `{amount_cents}`)
before invoking the handler. The surface itself short-circuits with `401
{"error":"Authentication required"}` when the principal is anonymous, so the
handler runs only for authenticated callers.

Body: `{"amount_cents": <int>}`. Required. `amount_cents` must be an integer
in the inclusive range `[100, 100000]`; otherwise the handler throws and the
surface renders an error response (HTTP 400 problem+json via the surface
library's common error handler).

The handler logic:
1. Validate `amount_cents` (integer, `100 ≤ amount_cents ≤ 100000`).
2. Look up the specialist via `getSpecialistById` (§9). If missing, error.
3. Ensure a Stripe customer via `ensureStripeCustomer` (§7.1) — idempotent.
4. Compute the gross charge: `gross = round(amount_cents * (1 +
   SERVICE_FEE_RATE))`. The customer pays the gross; the platform retains
   the fee and credits the user with `amount_cents` once the webhook fires.
5. Call `stripe.checkout.sessions.create({...})` with:
   - `payment_method_types: ["card"]`, `mode: "payment"`
   - `customer: <stripe_customer_id>`
   - one line item with `price_data.currency = "usd"`,
     `product_data.name = "Eloquent Credits"`, `unit_amount = gross`,
     `quantity: 1`
   - `metadata: {credit_amount_cents: String(amount_cents), source_app:
     "account"}` — read back by the `checkout.session.completed` webhook
     (§6.5) when minting the eventual internal credit grant.
   - `success_url: <APP_BASE_URL>/pricing?success=true`
   - `cancel_url:  <APP_BASE_URL>/pricing?canceled=true`
6. Return `{"url": <session.url>, "session_id": <session.id>}`.

Response on success: `200 {"url": <text>, "session_id": <text>}`. The actual
credit grant is created later by the `checkout.session.completed` webhook
(§6.5); this endpoint only *initiates* the hosted-checkout flow.

Errors:
- `401 {"error":"Authentication required"}` if no principal (surface
  short-circuit, before the handler runs).
- `400` on invalid `amount_cents` (missing, non-integer, below 100, above
  100000) — surfaced as RFC 9457 problem+json by the surface library's
  common error handler when the handler throws.

---

`POST /api/billing/meter` — authenticated **+ internal gate (§5.4)**.

Body: `{"specialist_id": <uuid>, "cost_mills": <int>, "identifier":
<text>, "metadata"?: <object>}`. First three required and truthy (else 400).
`cost_mills` must be a non-negative integer.

Behavior: §7.3. Records a row in `usage_events`. Does NOT call Stripe.

Response: `200 {"recorded": true}` on insert, `200 {"recorded": false,
"reason": "duplicate"}` if the `identifier` was already recorded.

---

`POST /api/billing/credit` — authenticated **+ internal gate (§5.4)**.

Body: `{"specialist_id": <uuid>, "amount_cents": <int>, "idempotency_key":
<text>, "category"?: "paid"|"promotional"|"reversal", "source"?: <text>,
"expires_at"?: <ISO-8601>, "metadata"?: <object>}`. First three required
(else 400). `category` defaults to `"paid"`. `source` defaults to
`"manual"`.

**Sign rules** (rejected `400 {"error":"sign mismatch"}` if violated):
- `category` of `"paid"` or `"promotional"` requires `amount_cents > 0`.
- `category` of `"reversal"` requires `amount_cents < 0`.

For reversals, `metadata.original_grant_id` SHOULD reference the credit
grant being offset (the spec does not enforce a FK, but downstream
reconciliation depends on it).

Behavior: §7.4. Records a row in `credit_grants`. Does NOT call Stripe.
Emits `credit.granted` for positive amounts and `credit.reversed` for
negative amounts.

Response: `200 {"granted": true, "grant_id": <uuid>}` on insert, `200
{"granted": false, "reason": "duplicate", "grant_id": <uuid>}` if the
`idempotency_key` already exists.

---

`POST /api/billing/holds` — authenticated **+ internal gate (§5.4)**.

Place a pre-authorization hold (§7.5).

Body: `{"specialist_id": <uuid>, "cost_mills": <int>, "identifier":
<text>, "ttl_seconds"?: <int>}`. First three required (else 400).
`ttl_seconds` defaults to `300`; min `10`, max `3600`.

Response:
- `200 {"placed": true, "hold_id": <uuid>, "expires_at": <ISO-8601>}`
- `200 {"placed": false, "reason": "duplicate", "hold_id": <uuid>,
  "expires_at": <ISO-8601>}` (idempotent re-hit on an active hold)
- `409 {"placed": false, "reason": "insufficient_balance" | "cap_exceeded"
  | "identifier_closed", "cap"?: "daily"|"monthly"|"lifetime"}` on
  rejection.

---

`POST /api/billing/holds/:id/settle` — authenticated **+ internal gate**.

Settle an active hold into a real usage event (§7.6).

Body: `{"identifier": <text>, "final_cost_mills"?: <int>,
"metadata"?: <object>}`. `identifier` required (becomes the resulting
`usage_events.identifier`). `final_cost_mills` defaults to the hold's
original `cost_mills`.

Response:
- `200 {"settled": true, "event_id": <uuid>, "refunded_mills": <int>}`
- `404` if the hold does not exist.
- `409 {"settled": false, "reason": "<settled|released|expired|over_spend
  |duplicate_event_identifier>"}` on rejection.

---

`POST /api/billing/holds/:id/release` — authenticated **+ internal gate**.

Release an active hold without spending it (§7.7).

Body: empty (`{}`).

Response:
- `200 {"released": true, "already_closed": <bool>}`
- `404` if the hold does not exist.
- `409 {"released": false, "reason": "settled"}` if the hold has already
  been settled (terminal — cannot be released).

---

`PATCH /api/specialists/:id/limits` — **owner only** (the caller is the
specialist `:id` themselves, or owns the specialist `:id` as an agent).

Set or clear per-specialist spend caps (§7.8).

Body: `{"daily_cap_cents"?: <int|null>, "monthly_cap_cents"?: <int|null>,
"lifetime_cap_cents"?: <int|null>}`. Any non-negative integer sets the
cap; explicit `null` clears the cap; omitted keys leave the existing
value unchanged.

Response: `200 {"daily_cap_cents": <int|null>, "monthly_cap_cents":
<int|null>, "lifetime_cap_cents": <int|null>}` — the resulting state of
all three caps after the update.

Note: an agent cannot raise or clear its own caps even though `requireOwner`
admits self-targeted calls. The route enforces this with an extra check:
if `:id == specialistId` AND the row has `owner_id IS NOT NULL` (i.e. the
caller is an agent acting on itself), reject with `403 {"error":"agents
cannot modify their own caps"}`. Only the owner can set agent caps.

### 6.5 Webhooks

`POST /api/webhooks/stripe` — public, signature-verified.

Steps in order:
1. Read the `stripe-signature` header. If missing, `400 {"error":"Missing
   stripe-signature header"}`.
2. Read the **raw** request body (don't parse JSON yet — Stripe's signature
   covers the literal bytes).
3. Verify the signature against `STRIPE_WEBHOOK_SECRET`. On failure, log and
   `400 {"error":"Invalid signature"}`.
4. Idempotency: try to insert a `processed_events` row with the event's
   `(event_id, event_type)`.
   - If a row with the same `event_id` already exists (i.e., the store
     reports the UNIQUE constraint violated), log "Duplicate webhook event
     skipped" and return `200 {"received": true}` — already processed.
   - On any other failure, rethrow.
5. Dispatch on `event.type`:
   - `"checkout.session.completed"`: only proceed if `payment_status ==
     "paid"`. Otherwise log and break. Look up the local specialist by
     `stripe_customer_id == session.customer`. If no specialist matches,
     log and break (do not error — stale customers shouldn't poison the
     webhook queue). Compute `credit_amount_cents = round(amount_total /
     (1 + SERVICE_FEE_RATE))`. If `credit_amount_cents > 0`, call the
     internal credit-grant operation (§7.4) with `category='paid'`,
     `source='checkout'`, `idempotency_key = session.id`. If the grant
     operation reports a **non-idempotency failure**, remove the
     `processed_events` row matching this event so retries can attempt
     again, and respond `500 {"error":"Credit grant failed"}`. A duplicate-
     key result (idempotency hit) means another delivery already applied
     this grant — treat as success.
   - Any other event type: log "Unhandled webhook event" and proceed.
6. Respond `200 {"received": true}`.

### 6.6 Deposits (x402)

`POST /api/deposit` — authenticated. **Not** behind the internal gate.

This endpoint is served by the **`x402_deposit_surface`** from
`eloquentsurfaces` (the federated catalog), NOT by a hand-rolled route in
this library. The surface owns the routing contract (path, OpenAPI shape,
detection rule, MCP/A2A discovery hooks); the account library owns the
business logic via the **`process_x402_deposit`** tool handler (§8).

The surface forwards the request body merged with the `X-Payment` header
(as `x_payment_header: string | null`) to `process_x402_deposit` and
renders the handler's return value. The handler returns an **envelope**
`{status, body, headers}` (see §8) so it can drive the x402 protocol's
two-phase handshake: HTTP-402 + paywall JSON in Phase 1, HTTP-200 +
`X-Payment-Response` header in Phase 2, HTTP-502 on facilitator failure,
HTTP-400 on bad input, HTTP-503 when the deposit feature is unconfigured.
The handler's two-phase flow (verify, settle, credit) is unchanged from
the client's perspective; only the implementation hosting it has moved
from a Hono-specific route into a transport-agnostic tool.

The x402 (HTTP 402) USDC deposit flow. An agent or owner pays USDC on-chain
to fund their balance. The credit always flows to the billing root (§7.2) of
the authenticated specialist, even if the caller is an agent — agents fund
their owner's pool, not a per-agent ledger.

The route is configured iff both `X402_FACILITATOR_URL` and
`X402_RECEIVE_ADDRESS` are set at boot. Otherwise it responds `503
{"error":"x402 deposit not configured"}` regardless of headers or body.

Request body: `{"amount_usd": <number>}`. Required, must be a positive
number. `amount_usd` is what the *caller is willing to pay*, denominated in
dollars (the service-fee split below comes out of this).

#### Phase 1 — no `X-Payment` header

The server treats the request as a quote/challenge:

1. Validate the body. Missing/non-positive `amount_usd` → `400
   {"error":"amount_usd required (positive number)"}`.
2. Translate to USDC base units (6 decimals):
   `requested_units = floor(amount_usd * 1_000_000)` as a decimal string.
3. Respond `402 Payment Required` with body:

   ```
   {
     "x402Version": 1,
     "error": "Payment required",
     "accepts": [
       {
         "scheme":             "exact",
         "network":            <X402_NETWORK>,
         "asset":              "USDC",
         "maxAmountRequired":  <requested_units>,
         "resource":           <absolute URL of this endpoint>,
         "description":        "Deposit USDC to Eloquent balance",
         "mimeType":           "application/json",
         "payTo":              <X402_RECEIVE_ADDRESS>,
         "maxTimeoutSeconds":  300,
         "extra": { "name": "USDC", "version": "2" }
       }
     ]
   }
   ```

The challenge is **stateless** — the server stores nothing. The client
constructs a signed USDC transfer matching the paywall and retries.

#### Phase 2 — request includes `X-Payment` header

`X-Payment` is a base64-encoded JSON payload per the x402 protocol.

1. Decode `X-Payment`. On decode/parse failure, respond `402` with the same
   paywall as Phase 1, with the `error` field set to `"invalid X-Payment
   header"`.
2. **Verify.** POST to `<X402_FACILITATOR_URL>/verify` with body
   `{"x402Version": 1, "paymentHeader": <decoded payload>,
   "paymentRequirements": <the `accepts` entry the server would have issued
   in Phase 1 for this amount>}`. If the facilitator returns
   `{"isValid": false, "invalidReason": <reason>}`, respond `402` with the
   same paywall, `error` set to the facilitator's reason. Any facilitator
   network error becomes `502 {"error":"x402 verify failed"}`.
3. **Settle.** POST to `<X402_FACILITATOR_URL>/settle` with the same body
   shape. Expect `{"success": true, "txHash": <hex>, "networkId":
   <string>, "payer": <address>}` on success. On failure response or
   network error: `502 {"error":"x402 settle failed"}`. **Do not** retry
   automatically — the facilitator owns retry semantics.
4. **Credit.** Let `paid_cents = floor(paid_units / 10_000)` (USDC has
   6 decimals; cents have 2; divide by 10⁴). Let `credited_cents =
   round(paid_cents / (1 + SERVICE_FEE_RATE))`. Resolve the caller's
   billing root (§7.2). Call the internal credit-grant function (§7.4)
   with:
   - `specialistId = <billing root>`
   - `amountCents = credited_cents`
   - `category = "paid"`
   - `source = "x402"`
   - `idempotencyKey = "x402:" + txHash`

   If the grant insert fails for *any reason other than the UNIQUE
   violation on `idempotency_key`*, the response is `502 {"error":"settled
   but credit grant failed", "tx_hash": <txHash>}` and the failure must be
   logged loudly. On-chain settlement is final; this state requires
   operator reconciliation (re-run the grant by hand with the same
   idempotency key).
5. Set response header `X-Payment-Response` to the base64-encoded JSON
   `{"success": true, "txHash": <txHash>, "networkId": <networkId>}`.
6. Respond `200`:

   ```
   {
     "deposited_cents": <paid_cents>,
     "credited_cents":  <credited_cents>,
     "grant_id":        <uuid>,
     "tx_hash":         <txHash>
   }
   ```

#### Why no internal gate

The Stripe checkout path is trusted because Stripe's webhook signature
proves the charge happened (§6.5). The x402 path is trusted because the
on-chain settlement is signed by the payer's wallet and confirmed by the
facilitator — trust comes from cryptographic settlement, not from the
caller's network location. No source-IP or shared-secret check would add
real assurance: the only way to fraudulently obtain credit is to control a
wallet that already transferred USDC to `X402_RECEIVE_ADDRESS`, which is
already a no-op (the value has been transferred and is recoverable on
chain).

#### Idempotency

Each on-chain settlement produces a unique `txHash`. Two Phase-2 retries
of the same `X-Payment` produce the same settlement (the facilitator
dedupes by nonce); both result in the same `txHash`. The second credit-grant
insert is then a UNIQUE violation on `idempotency_key`, returns the
original `grant_id` (§7.4 returns `{granted: false, grantId: <existing>}`),
and is reported to the caller as a successful 200 with the original
`grant_id`. Net effect: at most one credit grant per on-chain transaction,
idempotent against retries.


---

## 7. Billing operations

Billing splits into two domains:

- **Stripe**: only the card charge and its customer handle (§7.1).
- **Internal ledger**: balance, usage, and credit grants — owned by this
  service, computed from `credit_grants` and `usage_events` (§7.2–7.4).

The principle: a successful Stripe charge produces an *internal* credit
grant; nothing else is delegated to Stripe.

### 7.1 Ensure Stripe customer

Input: `specialistId`, `email`.

1. Read the specialist's `stripe_customer_id`.
2. If present, return it (fast path).
3. Otherwise create a Stripe customer with email + metadata
   `{specialist_id}`; idempotency key `"eq-customer-" + specialistId`.
4. Write the resolved customer ID back to the specialist row and re-stamp
   `updated_at`.
5. Return the customer ID.

No Stripe subscription is created. No Stripe billing meter, price, or credit
grant is touched.

### 7.2 Effective balance (internal)

Input: `specialistId` (may be either an owner or an agent).

1. **Resolve billing root.** Read the input row. If its `owner_id` is set,
   the billing root is `owner_id`; otherwise the billing root is the input
   row's own `id`. All sums below are computed against the root.
2. **Granted.** Sum `amount_cents` over `credit_grants` rows whose
   `specialist_id` equals the root and whose `expires_at` is either unset
   or in the future. Treat an empty set as `0`. Call this `granted`.
3. **Consumed.** Sum `cost_mills` over `usage_events` rows whose
   `specialist_id` is the root *or* an agent of the root (any specialist
   whose `owner_id` equals the root). Treat empty as `0`. Call this
   `consumed_mills`.
4. **Held.** Sum `cost_mills` over `usage_holds` rows in the **active**
   state (§2.2 `usage_holds`) whose `specialist_id` is in the same root +
   agents set. Call this `held_mills`.
5. `consumed_cents = ceil(consumed_mills / 10)`,
   `held_cents = ceil(held_mills / 10)`.
6. `balance_cents = max(granted - consumed_cents - held_cents, 0)` — clamp
   at zero. A negative balance is informational only and is not exposed to
   clients.
7. **Recent usage.** Sum `cost_mills` over the same root + agents set,
   restricted to rows with `recorded_at` within the last 30 days. Call this
   `recent_mills`.
8. `usage_cents = ceil(recent_mills / 10)`.
9. Return `{ balanceCents, usageCents, heldCents }`.

So: querying balance for an owner or for any of their agents returns the
*same* numbers — there is one pool of credit per account. The 30-day window
matches the previous Stripe-derived "current period usage" semantic so that
callers don't need to change their interpretation.

`getEffectiveBalance` is also exposed over HTTP as `GET /api/balance` via the
**`billing_balance_surface`** federated from `lib/surfaces` (§13.5). The
surface dispatches the in-process `get_balance` tool (§8) with empty args; the
`createAccountApp` adapter merges `specialistId` from the authenticated
principal before invoking this handler, so the over-the-wire contract is
"caller's own balance" without the client having to pass an id. The surface
itself short-circuits with `401 {"error":"Authentication required"}` when the
principal is anonymous, so the handler is only invoked for an authenticated
caller.

### 7.3 Record usage event (internal)

Input: `specialistId` (the *actor* — owner or agent), `costMills`
(non-negative int), `identifier` (string), `metadata` (optional object).

This operation is **atomic** with respect to concurrent recordings against
the same billing root — the implementation must use a transaction strong
enough to prevent two parallel calls from both passing cap or balance
checks and then over-committing. Acceptable strategies: serializable
isolation, or a row-level lock on the billing-root specialist held for the
duration of the check + insert.

Steps:

1. **Resolve billing root** of the actor (§7.2 step 1).
2. **Cap check.** For each non-null cap on the *actor* row, compute the
   in-window committed total — that is, the sum of:
   - the actor's `usage_events.cost_mills` whose `recorded_at` falls in
     the cap's window, plus
   - the actor's active `usage_holds.cost_mills` (regardless of window;
     holds are always counted), plus
   - the proposed new `costMills`.

   Windows:
   - `daily_cap_cents` → current UTC calendar day (`[today 00:00 UTC,
     tomorrow 00:00 UTC)`).
   - `monthly_cap_cents` → current UTC calendar month.
   - `lifetime_cap_cents` → no window; sum is over all time.

   If `ceil(in_window_mills / 10) > cap_cents` for any cap, reject:
   `{recorded: false, reason: "cap_exceeded", cap: "daily"|"monthly"|
   "lifetime"}`.
3. **Balance check.** Compute the root's effective balance (§7.2) and
   verify it is `>= ceil(costMills / 10)`. If not, reject:
   `{recorded: false, reason: "insufficient_balance"}`.
4. **Insert.** Try to insert a `usage_events` row with `(specialist_id =
   actor, cost_mills, identifier, metadata)`. The actor's ID is stored
   as-is, preserving which agent did the work for later auditing.
5. **Idempotency.** If a row with the same `identifier` already exists
   (duplicate-key on the UNIQUE constraint), return `{recorded: false,
   reason: "duplicate"}`. Any other error propagates.
6. On insert, return `{recorded: true, eventId: <id>}`.

Usage is recorded *against the actor*; balance is computed *against the
root* (§7.2). There is no fan-out to Stripe.

### 7.4 Create credit grant (internal, idempotent)

Input: `specialistId` (may be owner or agent), `amountCents` (non-zero int;
positive for credits, negative for reversals), `idempotencyKey` (string),
`category` (`"paid"` | `"promotional"` | `"reversal"`, default `"paid"`),
`source` (string, default `"manual"`), `metadata` (optional object),
`expiresAt` (optional timestamp).

**Sign rule** (reject with `{granted: false, reason: "sign_mismatch"}`):
- `paid` / `promotional` → must have `amountCents > 0`.
- `reversal` → must have `amountCents < 0`.

1. **Resolve to billing root.** As in §7.2: read the input specialist; if
   `owner_id` is set, the root is `owner_id`, otherwise the input's own
   `id`. Credit grants are always attributed to the root — agents cannot
   hold their own balance.
2. Try to insert a `credit_grants` row with
   `(specialist_id = root, amount_cents, category, source,
   idempotency_key, metadata, expires_at)`.
3. If a row with the same `idempotency_key` already exists (duplicate-key
   on the UNIQUE constraint), look up that existing row and return
   `{granted: false, reason: "duplicate", grantId: <existing id>}`. Any
   other error propagates.
4. Emit `credit.granted` (positive `amountCents`) or `credit.reversed`
   (negative) audit event in the same transaction as the insert.
5. On insert, return `{granted: true, grantId: <new id>}`.

Callers are responsible for choosing a stable `idempotencyKey` per logical
event (see §12). The Stripe checkout webhook uses `session.id`; provisioning
uses `"provision-" + specialistId + "-" + <unix-ms>`.

### 7.5 Place hold (internal)

Input: `specialistId` (actor), `costMills` (non-negative int), `identifier`
(string), `ttlSeconds` (optional, default `300`).

A hold reserves balance for a downstream operation that will later either
settle (§7.6) or release (§7.7). Until then the held amount counts against
the root's effective balance and against the actor's spend caps.

Atomically (same isolation requirement as §7.3):

1. **Resolve billing root** of the actor.
2. **Idempotency lookup.** If a `usage_holds` row already exists with this
   `identifier`:
   - If it is **active**, return `{placed: false, reason: "duplicate",
     holdId: <existing id>, expiresAt: <existing expires_at>}`. This is
     the safe re-entrant case.
   - If it is **settled / released / expired**, reject:
     `{placed: false, reason: "identifier_closed"}`.
3. **Cap check** for the actor, same algorithm as §7.3 step 2, but counting
   the proposed `costMills` toward the actor's active holds rather than
   actual usage. (The cap check formula is identical because step 2's
   "in_window committed total" already includes active holds.)
4. **Balance check.** Compute the root's effective balance (§7.2) and
   verify it is `>= ceil(costMills / 10)`. If not, reject:
   `{placed: false, reason: "insufficient_balance"}`.
5. **Insert.** Try to insert a `usage_holds` row with
   `(specialist_id = actor, cost_mills, identifier,
   expires_at = <now> + ttlSeconds * 1s, settled_event_id = NULL,
   released_at = NULL)`.
6. On insert, return `{placed: true, holdId: <new id>, expiresAt:
   <expires_at>}`.

### 7.6 Settle hold (internal)

Input: `holdId`, `finalCostMills` (optional non-negative int; default is
the hold's own `cost_mills`), `eventIdentifier` (string for the resulting
`usage_events` row).

Converts an active hold into a real usage event. The settled cost must not
exceed the originally held amount — settlements can under-spend (releasing
the difference back to balance) but never over-spend.

Atomically:

1. Look up the hold. If not found, reject `{settled: false, reason:
   "not_found"}`.
2. If the hold is not **active** (settled / released / expired), reject
   `{settled: false, reason: <state>}` where `<state>` names which.
3. If `finalCostMills > hold.cost_mills`, reject `{settled: false, reason:
   "over_spend"}`. (Callers needing more must place a new hold.)
4. Try to insert a `usage_events` row with `(specialist_id =
   hold.specialist_id, cost_mills = finalCostMills, identifier =
   eventIdentifier)`. If a row with that `identifier` already exists,
   reject `{settled: false, reason: "duplicate_event_identifier"}` —
   caller picked a clashing event id.
5. Set `hold.settled_event_id = <new event's id>`.
6. Return `{settled: true, eventId, refundedMills: hold.cost_mills -
   finalCostMills}`.

Note: settlement does **not** re-check caps or balance. Caps were enforced
when the hold was placed (§7.5); under-settling can only release funds, not
consume more.

### 7.7 Release hold (internal)

Input: `holdId`.

Releases an active hold without consuming any of it. The held funds become
available immediately.

Atomically:

1. Look up the hold. If not found, reject `{released: false, reason:
   "not_found"}`.
2. If the hold is already **settled**, reject `{released: false, reason:
   "settled"}` — settlement is terminal.
3. If the hold is already **released** or **expired**, return
   `{released: true, alreadyClosed: true}` — idempotent.
4. Set `hold.released_at = <now>`.
5. Return `{released: true, alreadyClosed: false}`.

### 7.8 Set spend caps (internal)

Input: `specialistId`, and any subset of `{dailyCapCents, monthlyCapCents,
lifetimeCapCents}`. Each value is either a non-negative integer (set cap)
or `null` (clear cap). Fields not present in the input are unchanged.

1. Update the named cap columns on the specialist row and re-stamp
   `updated_at`.
2. Return the resulting `{dailyCapCents, monthlyCapCents,
   lifetimeCapCents}`.

Authorization (when called via HTTP, §6.4) is **owner-only**: an owner may
set caps on themselves or on any of their agents; an agent may not modify
its own caps.

---

## 8. Backend tool handlers (in-process API)

The library exposes a flat dispatch table keyed by tool name. Each handler
takes a single object of arguments and returns a value (typed per tool).
The split below mirrors §6: **read tools** (§8.1) observe state and are
importable by sibling services — they call them in-process against the
shared Postgres, where SELECT-only cross-schema grants enforce the
read-only contract. **Mutate tools** (§8.2) effect state and are
HTTP-only for anything outside this service's container; sibling services
must reach them over the HTTP boundary (auth, audit), never by import,
even when the lib is on their import path.

### 8.1 Read tools

Read tools observe state and have no side effects. Sibling services may
import these handlers and call them in-process against the shared
Postgres — cross-schema grants are SELECT-only, so the database itself
enforces read-only access.

| Tool                       | Args                                                                                                    | Returns                                                  |
|----------------------------|---------------------------------------------------------------------------------------------------------|----------------------------------------------------------|
| `get_specialist`           | `{specialistId}`                                                                                        | `Specialist | null`                                      |
| `get_balance`              | `{specialistId}` (filled by adapter from `ctx.principal.id` when dispatched by `billing_balance_surface`) | `{balanceCents, usageCents, heldCents}`                  |
| `list_audit_events`        | `{specialistId, limit?, before?, eventTypes?}`                                                          | `{events: AuditEvent[], nextBefore: string \| null}`     |

### 8.2 Mutate tools

Mutate tools effect state. For anything outside this service's
container, they are only legitimately reachable through the HTTP
boundary (auth, audit) — sibling services must call them over HTTP,
never by import.

| Tool                       | Args                                                                                                    | Returns                                                  |
|----------------------------|---------------------------------------------------------------------------------------------------------|----------------------------------------------------------|
| `upsert_specialist`        | `{auth0UserId, email}`                                                                                  | `{specialist, isNew}`                                    |
| `create_wallet_specialist` | `{address}`                                                                                             | `{specialist, apiKey}`                                   |
| `create_api_key`           | `{specialistId, label?, expiresInSeconds?}`                                                             | `{plaintextKey, id, keyPrefix, label, createdAt}`        |
| `revoke_api_key`           | `{keyId, specialistId?}`                                                                                | `boolean` (true iff a row was revoked)                   |
| `ensure_stripe_customer`   | `{specialistId, email}`                                                                                 | `stripeCustomerId: string`                               |
| `create_checkout_session`  | `{specialistId, amount_cents}` (specialistId filled by adapter from `ctx.principal.id` when dispatched by `stripe_checkout_surface`)            | `{url: string, session_id: string}`                      |
| `wallet_challenge`         | `{address: string}`                                                                                     | `{message, nonce}` or `{status: 400, body}` envelope on invalid address |
| `wallet_verify`            | `{message: string, signature: string}`                                                                  | `{address, user_id, is_new_user, api_key?}` or 400/401 envelope         |
| `wallet_revoke_key`        | `{message: string, signature: string, key_id: string}`                                                  | `{revoked: true, key_id}` or 400/401/404 envelope                       |
| `wallet_rotate_key`        | `{message: string, signature: string}`                                                                  | `{revoked_count, api_key, key_id, key_prefix, warning}` or 400/401/404 envelope |
| `record_usage_event`       | `{specialistId, costMills, identifier, metadata?}`                                                      | `{recorded: boolean, eventId?, reason?, cap?}`           |
| `create_credit_grant`      | `{specialistId, amountCents, idempotencyKey, category?, source?, expiresAt?, metadata?}`                | `{granted: boolean, grantId: string}`                    |
| `process_x402_deposit`     | `{amount_usd: number, x_payment_header: string \| null}` (specialistId from `ctx.principal`)            | `{status, body, headers}` HTTP envelope (see §6.6)       |
| `place_hold`               | `{actorSpecialistId, costMills, identifier, ttlSeconds?}`                                               | `{placed: boolean, holdId?, expiresAt?, reason?, cap?}`  |
| `settle_hold`              | `{holdId, eventIdentifier, finalCostMills?, metadata?}`                                                 | `{settled: boolean, eventId?, refundedMills?, reason?}`  |
| `release_hold`             | `{holdId}`                                                                                              | `{released: boolean, alreadyClosed?, reason?}`           |
| `set_spend_caps`           | `{specialistId, dailyCapCents?, monthlyCapCents?, lifetimeCapCents?}`                                   | `{dailyCapCents, monthlyCapCents, lifetimeCapCents}`     |
| `create_agent`             | `{ownerId, label?, expiresInSeconds?}`                                                                  | `{specialist, apiKey}`                                   |
| `disable_specialist`       | `{specialistId, reason?}`                                                                               | `{specialist, already: boolean}`                         |
| `enable_specialist`        | `{specialistId, reason?}`                                                                               | `{specialist, already: boolean}`                         |

These handlers are thin wrappers around the same internal functions the HTTP
routes call. They MUST share state with the HTTP service (same DB connection,
same Stripe client).

`process_x402_deposit` is the **surface-facing** tool consumed by
`x402_deposit_surface` (§6.6). It is NOT a thin wrapper; it composes
challenge generation, the facilitator verify/settle round-trip, and the
underlying low-level `create_credit_grant` (§7.4) primitive. The two layers
are intentionally separate so sibling services that already hold a verified
on-chain settlement can still mint credit grants directly via
`create_credit_grant` without re-running the paywall handshake.

`process_x402_deposit` returns an HTTP **envelope** rather than a plain
result so it can drive the x402 protocol's two-phase HTTP behavior end to
end from a transport-agnostic handler: `status` controls the response code
(402 for the paywall challenge, 200 for a successful settle + grant, 502
when the facilitator fails or the grant insert fails after settlement, 400
on bad input, 503 when unconfigured); `headers` supplies the
`X-Payment-Response` header on success; `body` is the JSON envelope
matching §6.6's per-phase shapes. The surface (lib/surfaces) detects the
envelope by an explicit `{status, body, headers}` key allowlist and renders
it; anything else would be treated as a plain 200 JSON body.

Note that `get_balance`, `record_usage_event`, and `create_credit_grant` are
keyed on `specialistId` (an internal UUID), not on `stripeCustomerId`. Sibling
services don't need to know whether a specialist has a Stripe customer at all
in order to debit, credit, or query their balance.

Callers pass *any* specialist ID — owner or agent — and the service does the
right thing internally:

| Handler              | Effect of passing an agent ID                                                  |
|----------------------|--------------------------------------------------------------------------------|
| `get_balance`        | Returns the balance of the agent's owner (same number any of its siblings would return). |
| `record_usage_event` | Recorded against the agent (preserves which delegate did the work).            |
| `create_credit_grant`| Resolved to the owner; the grant is attributed to the owner, not the agent.    |
| `get_specialist`     | Returns the agent row literally (with `ownerId` set).                          |
| `create_api_key`     | Issues a key bound to the agent (`api_keys.specialist_id = agent_id`).         |

Sibling services therefore never need to carry both the agent ID and the
owner ID at the same time.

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
- **Billing**: split into two concerns —
  - *Stripe handle*: `ensureStripeCustomer` (§7.1) is the only Stripe-call site
    outside the webhook handler.
  - *Internal ledger*: `getEffectiveBalance` (§7.2), `recordUsageEvent`
    (§7.3), `createCreditGrant` (§7.4). All read/write only `credit_grants`
    and `usage_events`.
- **Auth middleware**: §5.
- **Route groups**: health, specialists, keys, billing, webhooks (§6).
- **App factory**: composes the above, given a dependency bundle
  `{db, stripe, stripePriceId, stripeMeterId, stripeWebhookSecret,
  serviceFeeRate}`. Installs the global error handler. Mounts route groups in
  the order: health → webhooks → (auth middleware over `/api/specialists/*`,
  `/api/keys`, `/api/keys/*`, `/api/billing/*`) → authenticated routes.
- **Service entry point**: reads env (§3), constructs the DB client and
  Stripe client (with a pinned API version), bootstraps the data shape once
  (idempotently), and builds
  the app.
- **Process entry point**: starts the HTTP server on `PORT` and logs
  `account listening on :<port>`.

---

## 10. Surfaces (delegated to `eloquentsurfaces`)

The service's discovery and protocol surfaces — `robots.txt`, `sitemap.xml`,
`llms.txt`, the A2A and MCP cards, OAuth-discovery metadata, the surface
catalog at `/api/surfaces`, the aggregated OpenAPI document at
`/api/openapi`, the agent + human homepages, and the `Link: rel="alternate"`
headers stamped on every response — are owned in full by the
**`eloquentsurfaces`** library and registered via `mountAll(...)` in the
account service's web mount (§13.1).

Account contributes:

- A **`ServiceProfile`** describing what the service is for, when to use it,
  and what it returns (§13.1). The library renders this into the agent
  homepage and `llms.txt` so the visible page and the machine layer derive
  from one source.
- Two **prebuilt distributions** (`web/agent`, `web/human`) the library
  serves at `/` for the resolved view (§13.2).

Account does **not** maintain its own surface catalog file or local
`SurfaceRegistration` types — those are canonical inside `lib/surfaces`
and any duplicate would be drift. Tests for the discovery surfaces
themselves live in `lib/surfaces/test/`; account's own tests cover only
account-specific business behavior (the JSON API, the web auth gate, the
ServiceProfile content).

---

## 11. Logging conventions

Operational logging is separate from the **audit log** (§2.2 `audit_events`).
The audit table is the durable, queryable, structured record of state
changes; the events below are best-effort diagnostics. Logs may be dropped or
rotated; audit rows may not.

All log lines are structured pino events emitted as `log.<level>({ ...fields }, "event_name")`.
The event name is always the second argument (a string). Never log a bearer
token, a signature value, a full `Stripe-Signature` header, or a raw request
body.

### Boot events (`src/index.ts`, `src/service.ts`)

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `account_listening` | info | `port` | server bound and ready |
| `internal_gate_not_configured` | warn | `reason` | `ACCOUNT_INTERNAL_IP_ALLOWLIST` or `ACCOUNT_INTERNAL_SECRET` is unset at startup (one warn per missing var) |
| `x402_deposit_not_configured` | warn | `reason` | `X402_FACILITATOR_URL` or `X402_RECEIVE_ADDRESS` is unset at startup (one warn per missing var) |
| `e2e_test_routes_exposed` | warn | `reason` | `E2E_TEST_MODE=true` is set — must never appear in production logs |

### Global error handler (`src/app.ts`)

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `request_error` | error | `err`, `request_id` | unhandled exception reaches the Hono error handler |

### Internal-gate middleware (`src/middleware/internal-gate.ts`)

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `internal_gate_denied` | warn | `reason`, `source_ip`, `path` | a request fails the internal gate; `reason` is one of `"ip_not_permitted"`, `"missing_signature"`, `"stale_signature"`, `"bad_signature"`, `"not_configured"` |

### Billing (`src/lib/billing.ts`)

Hold accepts (`hold_placed`, `hold_settled`, `hold_released`) are recorded as
`usage.hold_*` audit events in `audit_events` (§2.2); they do **not** emit
operational log lines.

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `usage_rejected` | warn | `specialist_id`, `reason`, `cost_mills`, `cap` (optional) | §7.3/§7.5 refuses a usage record or hold placement; `reason` is one of `insufficient_balance`, `cap_exceeded`, `duplicate` |

### x402 diagnostics (`src/lib/x402.ts`, `src/backend.ts`)

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `x402_verify_network_error` | error | `err`, `facilitator_url` | facilitator HTTP call in the verify phase threw a network error |
| `x402_settle_network_error` | error | `err`, `facilitator_url` | facilitator HTTP call in the settle phase threw a network error |
| `x402_settle_no_specialist` | error | `tx_hash` | payment settled on-chain but no `specialistId` was resolved (operator reconciliation required) |
| `x402_grant_failed_after_settle` | error | `tx_hash`, `network_id`, `specialist_id`, `idempotency_key`, `err` or `reason` | `createCreditGrant` threw or returned a non-duplicate failure after settlement (operator reconciliation required) |

### Stripe webhook events (`src/routes/webhooks.ts`)

The raw request body and full `Stripe-Signature` header are never logged —
signature failures log only the first 8 characters as `sig_prefix`.

| Event | Level | Key fields | Fires when |
|---|---|---|---|
| `stripe_webhook_signature_invalid` | warn | `err`, `sig_prefix` | `constructEvent` threw; response is 400 |
| `stripe_webhook_received` | info | `event_id`, `event_type` | dedupe insert succeeded; emitted before per-event dispatch |
| `stripe_webhook_duplicate` | info | `event_id`, `event_type` | UNIQUE 23505 on `processed_events.event_id`; Stripe retries are normal |
| `stripe_webhook_unpaid_skipped` | info | `event_id`, `session_id`, `payment_status` | `checkout.session.completed` with `payment_status !== "paid"` |
| `stripe_webhook_customer_missing` | warn | `event_id`, `session_id` or `customer_id` | no Stripe customer id on the session, or no specialist row matches `stripe_customer_id` |
| `stripe_credit_granted` | info | `event_id`, `customer_id`, `specialist_id`, `amount_minor_units`, `currency` | `createCreditGrant` returned granted (or duplicate) — the operator-facing "money moved" line |
| `stripe_webhook_dispatch_failed` | error | `err`, `event_id`, `event_type` | any per-event failure inside the post-dedupe try-block; route also rolls back `processed_events` and responds 500 |
| `stripe_webhook_unhandled` | info | `event_id`, `event_type` | event type not handled by the switch |

The shape of these event names and their key fields is a stable observable
surface; renaming an event name is a breaking telemetry change.

### 11.1 Auth event log shape

The Auth0 OAuth flow in `routes/auth.ts` emits eight named, structured events
on the shared pino logger. Every line carries `route: "auth"` (set via
`logger.child(...)`) plus the shared request-id stamped by the root
`requestLogger` middleware. Token material — `id_token`, `access_token`,
`refresh_token`, raw bearer strings, full claims, full email — is **never**
emitted. The events form a stable observable surface that operators may
filter on; renaming one is a breaking telemetry change.

| Event                          | Level | Fields                                            | Fires when                                   |
|--------------------------------|-------|---------------------------------------------------|----------------------------------------------|
| `auth_login_start`             | info  | `return_to` (relative path or `""`)               | `/api/auth/login` issues the Auth0 redirect  |
| `auth_callback_received`       | info  | `code_present`, `state_present` (booleans)        | `/api/auth/callback` enters                  |
| `auth_token_exchange_start`    | debug | (none)                                            | before POST `/oauth/token`                   |
| `auth_token_exchange_ok`       | info  | (none)                                            | token exchange returned 2xx                  |
| `auth_token_exchange_failed`   | error | `err: {code, message}`, `status` (number)         | token exchange returned non-2xx; **never** the body |
| `auth_jwt_verify_start`        | debug | (none)                                            | before `jose.jwtVerify`                      |
| `auth_jwt_verify_failed`       | error | `err: {code, message}` (sanitized — no claims)    | `jwtVerify` threw                            |
| `auth_session_created`         | info  | `specialist_id`, `email_domain` (after `@` only)  | sealed session cookie was set                |
| `auth_logout`                  | info  | `specialist_id` (or `null` if no session)         | `/api/auth/logout` enters                    |

---

## 12. Idempotency summary

Single place to find every idempotency boundary:

| Boundary                                | Key                                            | Mechanism                                 |
|-----------------------------------------|------------------------------------------------|-------------------------------------------|
| Stripe customer creation                | `eq-customer-<specialist_id>`                  | Stripe idempotency header                 |
| Webhook event processing                | Stripe `event.id`                              | UNIQUE on `processed_events.event_id`     |
| Credit grant (paid, from checkout)      | Stripe `session.id`                            | UNIQUE on `credit_grants.idempotency_key` |
| Credit grant (provisioning)             | `provision-<specialist_id>-<unix_ms>`          | UNIQUE on `credit_grants.idempotency_key` |
| Credit grant (manual / promotional)     | Caller-supplied                                | UNIQUE on `credit_grants.idempotency_key` |
| Credit grant (x402 deposit)             | `"x402:" + tx_hash`                            | UNIQUE on `credit_grants.idempotency_key` |
| Usage event                             | Caller-supplied `identifier`                   | UNIQUE on `usage_events.identifier`       |
| Hold placement                          | Caller-supplied `identifier`                   | UNIQUE on `usage_holds.identifier`        |
| Hold settlement                         | Caller-supplied event `identifier`             | UNIQUE on `usage_events.identifier`       |

---

## 13. Web surfaces (human and agent)

The account service is not only a JSON API; it also serves two browser-reachable
web front-ends from the *same* origin, split by path (not by user agent). The
three-face shape — agent/discovery at `/`, JSON API at `/api/*`, human SPA at
`/app` — is the canonical pattern in `dev/SERVICE_ACTIVATION.md`. Discovery,
the agent homepage, the static-asset adapter, and the surface catalog are all
imported from the `eloquentsurfaces` library; the service does **not** hand-roll
them. The human SPA is mounted directly by the account process under `/app`.

### 13.1 What the library provides (imported, not re-implemented)

The account service registers `builtinSurfaces` from `eloquentsurfaces` and mounts
them onto its Hono app. That single import supplies, for free:

- `GET /` — the stock **agent homepage** (no user-agent sniffing). Every visitor,
  human or agent, who hits `/` gets the same agent/discovery surface. The
  homepage advertises the human path via `humanAppPath` (default `/app`) so
  real users can follow a visible link into the dashboard. `?view=agent` and
  `?view=human` may still be honored as a stock fallback when no human
  distribution is mounted; on this service the canonical human path is `/app`.
- `GET /robots.txt`, `GET /sitemap.xml`, `GET /llms.txt` — discovery + a
  machine-readable service description.
- `GET /.well-known/agent.json` (A2A card), `GET /.well-known/mcp/server-card.json`
  (canonical MCP card, SEP-1649), `GET /.well-known/mcp.json` (shorthand alias
  for the same card), `GET /.well-known/oauth-authorization-server` (OAuth
  discovery).
- `GET /api/surfaces` (the surface catalog) and `GET /api/openapi`.
- `link_headers` — a pass-through that stamps `Link: rel="alternate"` /
  service-discovery headers on every response, including a pointer to
  `humanAppPath` so machine consumers learn the human entry without parsing
  HTML.

The service supplies a **`ServiceProfile`** (the structured decision object from
`SurfacesConfig`) describing what the account service is for, and sets
`SurfacesConfig.humanAppPath = "/app"`. The library renders both into the stock
agent homepage and `llms.txt` so the visible page, the discovery layer, and the
human entry point all derive from one source and cannot disagree.

### 13.2 The two web faces (path-split, one origin)

The account service wears two browser-reachable faces from one process. The
split is by path; there is no user-agent sniffing.

| Face  | Path                  | Source dir   | How it's mounted                       | Assets under |
|-------|-----------------------|--------------|----------------------------------------|--------------|
| agent | `GET /`               | `web/agent/` | `eloquentsurfaces` `Distributions.agent` mechanism (`loadDistributions` + `mountDistributionAssets`) | `/_agent/*`  |
| human | `GET /app`, `/app/*`  | `web/human/` | the account process's own static handler (`@hono/node-server/serve-static`) | `/app/<file>` |

The **agent distribution** at `/` is the only thing the surfaces distribution
mechanism serves. Its assets stay under the namespaced `/_agent/*` prefix the
library has always used. When the `web/agent/` distribution directory is absent,
the library falls back to the stock renderer derived from `ServiceProfile`, so
the service is never broken by a missing build.

The **human SPA** at `/app` is mounted by the account process itself, following
the complete-service pattern in `dev/SERVICE_ACTIVATION.md`:

```ts
// account createApp(), before mountAll() runs the surfaces mount at /
app.use("/app/*", serveStatic({
  root: "./web/human",
  rewriteRequestPath: (p) => p.replace(/^\/app/, ""),
}));
app.get("/app", (c) => c.redirect("/app/"));
```

This serves `web/human/index.html` at `GET /app/` and `web/human/<file>` at
`GET /app/<file>`, with an SPA-shell fallback so client-side routes
(`/app/keys`, `/app/billing`, etc.) resolve to `index.html`. The HTML and its
script/link refs use the `/app/` base — there is no `/_human/*` namespace.

Same-origin by construction: the human SPA's `fetch("/api/...")` calls land on
the same process, so no CORS rule, no reverse-proxy hop, and no extra Caddy
configuration is needed.

### 13.3 The agent interface is `/`

The agent interface is **`/` itself**. There is no `/agents` route, no
`/agents` → `/?view=agent` redirect, and no `/agents` alias. The human page's
steering copy and machine-readable hints point automation at `/`, not at a
separate path.

The `link_headers` pass-through still stamps `Link: rel="alternate"` headers
that advertise the human path at `humanAppPath` (`/app`) and the agent/discovery
face at `/`. `llms.txt`, the A2A card, the MCP card, and the JSON-LD on the
agent homepage all reference the same `/` agent entry. The agent interface as a
whole is the union of: the agent web app at `/`, the discovery endpoints
(§13.1), the documented JSON API (§6), and the in-process tool handlers (§8).

### 13.4 Design authority lives with each site

This document specifies the account *surface* generically — the data model, the
API, the billing semantics, and the fact that two web front-ends exist. It does
**not** specify the design of either web app. Each web app is its own website
with its own root spec, and is developed in that context:

- `./web-agent.md` — the **agent-facing** account console served at `GET /`.
  A deliberately simple, semantic, accessible, screenshot- and DOM-legible
  surface where every control maps 1:1 to a documented JSON endpoint. Optimized
  per `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`.
- `./web-human.md` — the **human-facing** account dashboard served at
  `GET /app/` (and `GET /app/*` for client-side routes). A rich, polished human
  UI that *also* steers automation toward `/` using clean, standards-based,
  non-deceptive signals and a server-side read/draft/commit boundary for
  sensitive actions. Optimized per `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`.

Treat each `web/<view>/SPEC.md` as the authoritative root of that website.
Changes to a site's layout, copy, controls, or behavior are specified there, not
here.

### 13.5 Web auth (OAuth for browsers, Bearer bypass for automation)

The two browser-reachable shells at `/` (agent) and `/app/*` (human) are gated
by a **web auth** middleware that runs before the surfaces mount and before the
human static handler. The JSON API at `/api/*` keeps its existing bearer
middleware (§5.1) unchanged.

The gate's behavior is:

| Request                                                 | Result                                            |
|---------------------------------------------------------|---------------------------------------------------|
| `GET /` or `GET /app/*` — no session, no Bearer         | `302` → OAuth login (Auth0)                       |
| Same — valid `Authorization: Bearer eqk-…` (per §5.2)   | `200` — serve shell (automation bypass)           |
| Same — invalid / expired / revoked Bearer               | `401`                                             |
| OAuth callback succeeds                                 | Session cookie set; web app calls `/api/*` with the session cookie |
| `GET /api/*`                                            | Bearer middleware (§5.1) — unchanged              |
| Discovery: `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/.well-known/*`, `/api/surfaces`, `/api/openapi` | **Public** — no OAuth gate, no bearer required |

**Static assets** under `/app/*` and `/_agent/*` are served **publicly** (no
OAuth gate, no bearer required). The HTML shell already requires auth; the JS,
CSS, and other static assets that the shell pulls in are not sensitive on their
own and are typical CDN-eligible files. Implementations follow this choice
without further conditional logic.

**OAuth/OIDC**: the gate uses Auth0 via OIDC. The flow is
`/api/auth/login` → Auth0 → `/api/auth/callback` → set sealed session cookie
→ redirect back to the originally requested path. The callback handler upserts
the owner specialist via `upsertSpecialist` (§5.3 / `internals`), so first-time
sign-in lands a row in `account.specialists` with `auth0_sub` populated. The
session cookie carries only the specialist id and minimal claims; sensitive
state lives server-side.

**OAuth cookies (CSRF + post-callback bounce-back)**:

- `oauth_state` — `nanoid()` value generated at `/api/auth/login` time and
  sent as the `state` query param to Auth0. The callback rejects with 403
  if either side is missing or mismatched. Cookie attributes:
  `Path=/; HttpOnly; SameSite=Lax; Max-Age=600` (plus `; Secure` in prod).
- `oauth_return_to` — set only when the `?returnTo=` query value passes
  the **`isRelativePath`** guard (starts with `/`, no `//`, no scheme,
  hostname must resolve to `localhost` after `new URL(path,
  "http://localhost")`). Invalid values are silently dropped; the
  callback falls back to `/app/`. Same cookie attributes as above.
- Both cookies are cleared on the callback (Max-Age=0) regardless of
  outcome.

Every `Set-Cookie` write in the callback **must** use `{ append: true }`
on Hono's `c.header()` — the default behavior replaces prior values, so
the last write silently drops the session cookie and the browser ends
up in an infinite redirect loop. The login, callback, logout, and dev
helpers all share this contract.

**Session cookie (`eq_account_session`)**: sealed via `iron-webcrypto`
using `AUTH0_SECRET` (≥32 bytes). Payload: `{specialistId, auth0UserId,
email, name?, picture?}`. Lifetime: 7 days. Attributes:
`Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` (+ `; Secure` in prod).

**Session vs bearer in browsers**: human and agent shells, once loaded, call
`/api/*` either with the session cookie (`credentials: "include"`) when the
user authenticated via OAuth, or with the `Authorization: Bearer eqk-…` header
when the agent console's explicit "Connect with API key" form was used. The
two paths are independent; the API treats either as a valid principal.

**Mount order** in `createAccountApp`:

1. Health (`GET /health`) — public, no middleware.
2. Webhooks (`/api/webhooks/*`) — Stripe signature verification, no auth gate.
3. Discovery endpoints (mounted by `eloquentsurfaces` — public).
4. Web auth gate — guards `/` (HTML) and `/app/*` (HTML); lets static asset
   requests pass through.
5. API bearer auth (§5.1) for `/api/*` (excluding the public endpoints above).
6. Routes and the static handler for `/app/*` (and `web/agent/`'s assets at
   `/_agent/*`).
7. The surfaces mount that owns `GET /` — runs after the gate, so an unauth'd
   browser hitting `/` is redirected before the agent shell HTML is composed.

**Federated payment-layer surfaces.** The four federated surfaces
(`x402_deposit_surface`, `billing_balance_surface`, `stripe_checkout_surface`,
`siwe_wallet_auth_surface`) ship in `eloquentsurfaces` but are deliberately
NOT in `builtinSurfaces` because they reference tool handlers only this
service can satisfy (DB + Stripe + chain access). They are registered
explicitly inside `createAccountApp`, and the single `mountAll(...)` call
in `createAccountApp` mounts them onto the Hono app **regardless of
whether `deps.web` is configured**. The federated surfaces always serve
their HTTP routes (e.g. `POST /api/deposit`, `GET /api/balance`, `POST
/api/checkout`, `GET /api/wallet/challenge`, `POST /api/wallet/verify`,
`POST /api/wallet/revoke-key`, `POST /api/wallet/rotate-key`) so a
headless JSON-only deployment that omits the web shells still exposes
the payment + wallet auth endpoints. All four are registered against the
same `mountAll` invocation; the API bearer middleware (§5.1) is applied
to `/api/balance`, `/api/deposit`, and `/api/checkout` so each of those
surfaces' `resolvePrincipal` sees the stamped `specialistId` and the
adapter can merge it into the dispatched tool args.

**Wallet endpoints are NOT bearer-authenticated.** `/api/wallet/*` paths
are deliberately omitted from the bearer middleware list above — the
SIWE signature on the body (verified by `wallet_verify`,
`wallet_revoke_key`, and `wallet_rotate_key` via
`verifySiweSignature`) is itself the auth, and `wallet_challenge` is
public by design (an unauthenticated wallet has to be able to ask for a
challenge before it can prove ownership). The handlers derive caller
identity from the recovered signer address rather than from
`ctx.principal`. If the bearer middleware were applied here it would
reject every anonymous client and break the very flow the surface
exists to support.

`mountAccountWeb` (the helper for the homepage + distribution surfaces)
only **registers** the web-facing builtin surfaces; it no longer calls
`mountAll`. That single `mountAll` invocation in `createAccountApp`
combines the federated registrations and (when `deps.web` is set) the
web registrations, so a host gets one consistent surface catalog and
one consistent `currentBackend` regardless of which faces are mounted.

**Environment variables** (added to the account `.env.example`):

- `AUTH0_DOMAIN` — the Auth0 tenant (e.g. `eloquent.us.auth0.com`).
- `AUTH0_CLIENT_ID` — the Auth0 application's client id.
- `AUTH0_CLIENT_SECRET` — the Auth0 application's client secret.
- `AUTH0_SECRET` — the secret used to seal the session cookie. Must be at
  least 32 bytes (iron-webcrypto rejects shorter passwords).
- `APP_BASE_URL` — the canonical base URL of this account deployment, used
  to build the OAuth `redirect_uri` and post-login return targets. The
  service falls back to the legacy `PUBLIC_URL` and `ACCOUNT_BASE_URL`
  env names if `APP_BASE_URL` is absent, in that order, so deployments
  predating this rename continue to boot. New deployments should set
  `APP_BASE_URL` directly.

The detailed shape of the login, callback, logout, and `me` endpoints, and the
client-side handling of session vs bearer, are specified in `./web-agent.md`
§3 and `./web-human.md` §7. The rules in this section are the boundary
contract those specs build on.

---

## 14. Out of scope

- Provisioning the Postgres role and schema (handled by a shared bootstrap
  step).
- The cross-schema GRANTs that let sibling services read this schema (also
  shared bootstrap).
- The Auth0 sign-up flow that triggers `upsertSpecialist` and the free-trial
  credit grant — those live in the caller; this service exposes the building
  blocks.
- The `/.well-known/*` discovery endpoints — they appear in the surfaces
  catalog but are not implemented as routes here yet. (The x402 deposit
  endpoint *is* implemented; see §6.6. Wallet challenge/verify primitives
  are in scope and live in §15; the ToolHandlers that bind them to HTTP
  endpoints land via the follow-up Phase B mount described in §15.)
- Agent lifecycle, policy, and labelling. Agent specialist *rows* are stored
  here (with `owner_id` set), but the logic that decides when to create,
  rotate, suspend, or retire an agent lives in a separate `agents` service.
  `account` exposes the storage shape and the resolution rules (§2.2, §7.2);
  the agents service does the writes.

---

## 15. Wallet authentication (SIWE)

The account service supports authentication by Ethereum wallet via the
**EIP-4361 Sign-In With Ethereum** (SIWE) protocol. The protocol is
challenge/verify: a client claims an address, the server returns a SIWE
message bound to a single-use nonce, the client signs the message with the
wallet's private key, and the server verifies the signature. A successful
verify resolves to a `specialists` row keyed by the wallet address — the
existing `create_wallet_specialist` semantics (§6.2) are reused to provision
the row on first sign-in.

The crypto primitives (§15.2) and the four tool handlers + federated
surface mount (§15.4) ship together: §15.2 lands in Phase B-prereq, §15.4
in Phase B. End to end, a wallet-native client gets a challenge from
`/api/wallet/challenge`, signs it locally, posts it back to
`/api/wallet/verify` to provision (or find) the matching specialist row
and receive an API key, and can later rotate or revoke that key via the
two SIWE-gated endpoints — all without ever holding a bearer token
beyond the API key it issued itself.

### 15.1 Flow

1. **Challenge.** The client posts an Ethereum address. The server:
   - Validates the address (EIP-55 / `isAddress`).
   - Generates a fresh nonce via siwe's `generateNonce()` (not `nanoid` —
     nanoid's default alphabet emits hyphens/underscores that violate
     EIP-4361's alphanumeric ABNF and are rejected by `SiweMessage`).
   - Inserts a `siwe_nonces` row with `expires_at = <now> + 5min`.
   - Returns a SIWE message string (`SiweMessage.prepareMessage()`) plus
     the nonce. The message bundles `domain`, `address` (checksummed),
     `statement`, `uri`, `version="1"`, `chainId`, `nonce`, and
     `issuedAt`.
2. **Sign.** The client signs the SIWE message string with the wallet's
   private key (standard EIP-191 personal-sign).
3. **Verify.** The client posts the SIWE message + the hex signature. The
   server:
   - Parses the message with `new SiweMessage(message)`.
   - Calls `siweMessage.verify({signature, domain, nonce})`. The `siwe`
     library cryptographically recovers the signer and asserts it matches
     the message's `address`. Domain and nonce binding are checked
     against the values the server is expecting (not values the client
     is free to swap).
   - Asserts `chainId === SIWE_CHAIN_ID`.
   - Atomically consumes the nonce: `DELETE FROM siwe_nonces WHERE nonce
     = ${nonce} RETURNING expires_at`. If the DELETE returns zero rows
     the nonce was never issued or has already been consumed; reject.
   - Belt-and-suspenders: if the returned `expires_at` is in the past,
     reject.
   - Returns the checksummed signer address on success, or `null` on any
     failure (signature mismatch, wrong chain, missing/expired nonce,
     malformed input). Failures collapse to a single `null` to avoid
     disclosing *why* a verification failed.
4. **Resolve specialist.** The caller of the verify primitive looks up
   the `specialists` row whose `wallet_address` matches the returned
   address. If none exists, the caller uses `create_wallet_specialist`
   (§6.2) to provision a new wallet-only owner. (This last step is the
   Phase-B `wallet_verify` handler's job; the primitive itself only
   confirms the signature.)

### 15.2 Crypto helpers

These are the **public** exports of `lib/account/src/lib/siwe.ts`. They
take a `postgres.Sql | postgres.TransactionSql` handle so they compose with
the rest of the account library (§9). Config knobs (`domain`,
`appBaseUrl`, `statement`, `chainId`) are passed in an explicit options
argument rather than imported from a module-level config so they remain
testable and so a sibling embedding the helpers can supply its own values.

```ts
export interface SiweOptions {
  domain: string;         // EIP-4361 domain — defaults to host of APP_BASE_URL
  appBaseUrl: string;     // becomes the SIWE message's `uri`
  statement?: string;     // human-readable one-liner; default "Sign in to Eloquent"
  chainId?: number;       // expected chain id; default 1 (mainnet)
}

// EIP-55 checksum normalisation. Throws on invalid input.
export function normalizeAddress(address: string): string;

// Insert a nonce row + return the SIWE message string and the nonce.
export function createSiweChallenge(
  sql: SqlOrTx,
  address: string,
  opts: SiweOptions,
): Promise<{ message: string; nonce: string }>;

// Verify the signature, atomically consume the nonce, return the
// checksummed signer address on success or null on any failure.
export function verifySiweSignature(
  sql: SqlOrTx,
  message: string,
  signature: string,
  opts: SiweOptions,
): Promise<string | null>;

// Periodic sweep — DELETE all rows whose expires_at < now(). Returns the
// number of rows deleted. Cron-friendly (idempotent, fast).
export function cleanExpiredNonces(sql: SqlOrTx): Promise<number>;
```

### 15.3 Failure modes

`verifySiweSignature` returns `null` for every rejection. Internally the
following are all treated identically from the caller's perspective:

- Malformed SIWE message string (parse error).
- Domain mismatch — the message's `domain` does not match `opts.domain`.
- Nonce mismatch — the message's `nonce` does not match what the
  signature was bound to.
- Cryptographic signature failure — recovered signer != message address.
- Chain id mismatch — `message.chainId !== opts.chainId`.
- Nonce not in `siwe_nonces` (never issued, or already consumed).
- Nonce row found but `expires_at` is in the past.

The collapsed `null` return mirrors the §5.2 hot-path lookup's "collapse
to a single rejection outcome" rule — the verifier must not disclose
*why* a particular sign-in failed, only that it did.

### 15.4 Tool handlers

Phase B adds four ToolHandlers backed by the helpers in §15.2. All four are
dispatched by the `siwe_wallet_auth_surface` federated surface registered
in `createAccountApp` (§13.5). Each handler may return either a plain
success body (rendered as a 200 JSON response) or an HTTP envelope
`{status, body, headers?}` that the surface uses to set precise non-200
status codes for the SIWE-specific failure modes (400 malformed input,
401 invalid signature, 404 missing wallet or key). The envelope contract
mirrors `process_x402_deposit` (§6.6) and is detected by the surface via
an explicit `{status, body, headers}` key allowlist.

| Tool                 | Args                                                    | Returns                                                                                                       |
|----------------------|---------------------------------------------------------|---------------------------------------------------------------------------------------------------------------|
| `wallet_challenge`   | `{address: string}`                                     | `{message, nonce}` on valid address; `{status: 400, body: {error}}` envelope when `normalizeAddress` rejects. |
| `wallet_verify`      | `{message: string, signature: string}`                  | `{address, user_id, is_new_user, api_key?}` on success (the `api_key` field is present only when a new wallet specialist is provisioned); `{status: 400, body: {error}}` on missing fields; `{status: 401, body: {error}}` when `verifySiweSignature` returns null. |
| `wallet_revoke_key`  | `{message: string, signature: string, key_id: string}`  | `{revoked: true, key_id}` on success; `{status: 400}` on missing fields; `{status: 401}` on bad signature; `{status: 404}` when the wallet has no specialist or `revokeApiKey` finds no matching active row. |
| `wallet_rotate_key`  | `{message: string, signature: string}`                  | `{revoked_count, api_key, key_id, key_prefix, warning}` on success; `{status: 400}` on missing fields; `{status: 401}` on bad signature; `{status: 404}` when the wallet has no specialist. |

`wallet_verify` resolves or provisions the matching `specialists` row by
first calling `getSpecialistByWallet` (§9) on the lowercased recovered
address; if no row exists it calls `createWalletSpecialist` (§6.2) to
mint a new wallet-only specialist plus its first API key, and returns
`is_new_user: true` with the freshly issued `api_key`. Returning wallets
get `is_new_user: false` and **no `api_key`** in the response (the
caller already has one from the first sign-in and can rotate it via
`/api/wallet/rotate-key` if needed).

`wallet_revoke_key` revokes a single key scoped to the specialist
resolved from the SIWE signature: `revokeApiKey(db, key_id,
specialist.id)` is run, and a `false` return — meaning the key id either
didn't exist or wasn't owned by the wallet — collapses to a 404. The
scoping prevents one wallet from revoking another wallet's key by
guessing a key id.

`wallet_rotate_key` revokes every active key owned by the specialist,
counts how many were revoked, then mints a fresh `"rotated via SIWE"`
labelled key via `createApiKey`. It uses `listApiKeys` + per-row
`revokeApiKey` (rather than `revokeAllApiKeys`) so each revocation emits
its own `key.revoked` audit event with the recovered signer as actor.
The returned `warning` field reminds the caller that the plaintext key
will not be retrievable later.

Surface mount (§13.5): `siwe_wallet_auth_surface` is registered next to
the other three federated surfaces inside `createAccountApp`. The `/api/wallet/*`
paths are deliberately omitted from the bearer middleware allowlist
because the SIWE signature on each request body is the auth.

The `Specialist`-shaped extras Phase B needs:

- `getSpecialistByWallet(sql, address): Promise<Specialist | null>` —
  already exported by `lib/account/src/lib/specialists.ts` (§9). Looks
  up by lowercased `wallet_address`. The wallet handlers call this
  before deciding whether to mint a new row or revoke/rotate existing
  keys.

Config thread-through: `createAccountApp` passes a `SiweOptions` bundle
(derived from `appBaseUrl` + a default statement + chain id `1`) into
`createAccountBackend`, which forwards it to every wallet handler. This
keeps the SIWE config testable (override via `AppDeps`) without
introducing a module-level config import.

---

## 16. Security hardening

### 16.1 Rate limiting

In-memory sliding-window rate limiting is applied to the routes most vulnerable
to brute-force or enumeration attacks. The limits below are per-IP:

| Route                            | Limit                  |
|----------------------------------|------------------------|
| `GET /api/auth/login`            | 20 requests / minute   |
| `GET /api/auth/callback`         | 20 requests / minute   |
| `POST /api/specialists`          | 30 requests / minute   |
| `POST /api/specialists/wallet`   | 20 requests / minute   |
| `POST /api/deposit`              | 30 requests / minute   |
| `POST /api/specialists/:id/keys` | 20 requests / minute   |

When a request exceeds the limit, the service responds `429 {"error":"Too
many requests"}`. The limiter is in-memory and per-process; it resets on
restart. It is an abuse deterrent, not a hard billing guardrail — the internal
billing caps (§7.3, §7.5) are the hard limits.

Rate limiting is applied **before** authentication so that brute-force attempts
cannot exhaust the auth layer's DB connection pool. The IP is resolved using
the same proxy-aware strategy as the internal gate (§5.4): the TCP peer when
`INTERNAL_TRUST_PROXY=false`, the right-most XFF entry when `=true`.

### 16.2 Service-key and wallet-specialist gating

`POST /api/keys` (service-key issuance) and `POST /api/specialists/wallet`
(wallet-only specialist creation) are sensitive operations that should not be
callable by arbitrary authenticated specialists.

- `POST /api/keys` — in addition to the bearer-token middleware (§5.1), the
  caller must pass the **internal gate** (§5.4). A regular specialist's bearer
  token satisfies §5.1; the IP+HMAC layer of the internal gate ensures the
  call originated from a trusted internal service, not an arbitrary internet
  client.
- `POST /api/specialists/wallet` — in addition to bearer auth, the caller must
  pass the internal gate. Wallet specialists are provisioned by an internal
  flow; the route must not be open to arbitrary authenticated callers.

### 16.3 IDOR fix on POST /api/specialists

The `POST /api/specialists` upsert (§6.2) previously accepted an arbitrary
`auth0_user_id` from any authenticated caller. This is an Insecure Direct
Object Reference: a caller who knows (or can guess) another specialist's
`auth0_user_id` can overwrite that specialist's email. The route is now gated
behind the **internal gate** (§5.4) so only trusted services (the Auth0
callback, the agent spawner, and the provisioner) may drive upserts on behalf
of other identities. The Auth0 callback (`/api/auth/callback`) invokes the
same `upsertSpecialist` function in-process and is unaffected — it is not an
HTTP route under `/api/specialists`.

### 16.4 Security response headers

Every HTTP response from this service carries the following headers:

```
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Strict-Transport-Security: max-age=63072000; includeSubDomains
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'
```

The CSP `script-src 'self'` means no inline scripts and no cross-origin
scripts. The HTML shells (served at `/` and `/app/`) use no inline scripts or
eval; all JS is loaded as external files from the same origin.

### 16.5 AUTH0_SECRET entropy floor

The `AUTH0_SECRET` environment variable is required to have at least 32
characters. Iron-webcrypto (the session-cookie sealing library) requires 32+
bytes of entropy for its key derivation; a shorter secret would silently
weaken the sealed sessions. The service throws at startup if
`AUTH0_SECRET.length < 32` with an explicit message:
`"AUTH0_SECRET must be at least 32 characters"`.

### 16.6 __Host- session cookie prefix in production

When `NODE_ENV=production`, the session cookie name is `__Host-eq_account_session`
instead of `eq_account_session`. The `__Host-` prefix is a browser security
mechanism that enforces:
- The `Secure` attribute (cookie is only sent over HTTPS).
- `Path=/` (cookie applies to the whole origin, not a sub-path).
- No `Domain` attribute (cookie is not sent to subdomains).

In local development (`NODE_ENV` anything other than `"production"`) the plain
`eq_account_session` name is retained so the service works on plain HTTP.

All cookie-reading code (auth middleware, web gate, auth routes) is
parameterised on the cookie name so that both production and development paths
use the same logic with a different literal.

### 16.7 XSS-safe DOM construction in web apps

The web shells (`src/web/human/app.js` and `src/web/agent/app.js`) must not
use `innerHTML` with interpolated data. All table and element construction must
use the safe DOM APIs: `createElement`, `textContent`, `appendChild`,
`replaceChildren`, `insertAdjacentHTML` **only with static literal strings** (no
template-interpolated variables). Specifically:

- `innerHTML` with static structural HTML (table headers, captions) is
  permitted because it contains no user-controlled values.
- `innerHTML` that interpolates any value from an API response or from
  user input is forbidden. Replace with `textContent` assignments or
  `createElement`/`appendChild` chains.

### 16.8 X-Forwarded-For trust model (internal gate)

The internal gate's `resolveSourceIp` function (§5.4) uses the **right-most**
entry of `X-Forwarded-For` when `INTERNAL_TRUST_PROXY=true`. This is correct
for the single-proxy Caddy topology: Caddy appends the connecting client's IP
as the right-most XFF entry, so spoofed XFF headers from upstream are safely
ignored. Implementations must document this assumption in the source and must
not make the hop-count configurable — the single-proxy topology is committed
infra. If the topology changes (multiple proxies), the correct fix is a new
`INTERNAL_TRUSTED_HOPS` env var, not silent behaviour change.
