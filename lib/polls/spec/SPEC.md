# polls — service spec

Status: **partial** — this spec covers **only the authentication surface**.

> **Scope note.** polls predates the monorepo and is the codebase
> `lib/surfaces` was extracted from. Its full migration onto the shared
> registry, the trinity layout, and the repo's dependency conventions is
> tracked by `dev/decisions/0002-polls-full-migration.md` and runs as its
> own project. This document is the **first brick** of that migration:
> it specifies polls' adoption of the shared platform auth module
> (`eloquentsurfaces/auth`, decision 0001) and nothing else. Polls,
> billing, surfaces, the MCP transport, and the drizzle data
> model are **not** specified here yet.
>
> **Status: deferred** for everything outside §1–§5 below — the
> remaining surface area is specified during the 0002 migration.

---

## 1. Authentication (the surface this spec covers)

Auth is provided by the shared platform module **`eloquentsurfaces/auth`**
per `lib/surfaces/spec/auth.md`. polls hosts no auth implementation of its
own — no hand-rolled bearer middleware, no Auth0/OIDC routes, no session
sealing, no bespoke account HTTP client, and no direct `account.api_keys`
reads or writes on the hot path. This section specifies only the
polls-specific *configuration* of the module and the polls-specific
contracts layered on it.

polls is the one service that authenticates API routes by **either** a
sealed session cookie **or** a Bearer key (browsers and agents share the
same endpoints). Both the polls row in `auth.md` §8 and the polls-specific
change in §9 (change 7) apply.

### 1.1 Bearer-key validation

One `KeyValidator` instance (auth.md §3.1–§3.2) backs the API middleware
(§1.2). Configuration:

| Option                     | Value                                                  |
|----------------------------|--------------------------------------------------------|
| `db`                       | the **underlying postgres.js client** (the `postgres()` client constructed before `drizzle()` wraps it), not the Drizzle instance |
| `schema`                   | `"account"` (cross-schema SELECT grant)                |
| `masterKey`                | unset — polls does not honor a master key on its API   |
| `masterCallerSpecialistId` | unset                                                  |
| `cacheTtlMs`               | unset (no cache)                                        |
| `onValidKey`               | `accountClient.touchLastUsed(keyHash)` (§1.5)          |

Validation semantics are the module's (auth.md §3.2): the `eqk-` prefix
guard rejects non-platform tokens **without any DB query**; one LEFT-JOIN
lookup means **service keys (`specialist_id IS NULL`) validate**; every
failure gate (no row, revoked, expired, specialist disabled, owner
disabled) collapses to a single null with no reason leakage.

The retired hand-rolled lookup (`lib/account-reads.ts`
`lookupApiKeyFromAccount`) hashed with `crypto.subtle` and issued a dead
`UPDATE account.api_keys` the SELECT-only grant rejected. The module
hashes with `node:crypto` (identical bytes) and delegates `last_used_at`
to account over HTTP (§1.5); the dead UPDATE is gone.

### 1.2 API middleware and auth context

polls' `requireAuth` and `optionalAuth` are built on
`createAuthMiddleware(validator, { sessionSecret, cookieName })`
(auth.md §3.3) with the session-cookie fallback enabled so a sealed
`ep_session` cookie authenticates API routes (Bearer wins when both are
present):

| Option          | Value                                       |
|-----------------|---------------------------------------------|
| `validator`     | the §1.1 instance                           |
| `required`      | `true` for `requireAuth`, `false` for `optionalAuth` |
| `sessionSecret` | `AUTH0_SECRET`                              |
| `cookieName`    | `"ep_session"`                              |

On success the middleware sets the single `eqAuth` context value. Route
handlers read it ONLY through `getAuth(c)` (auth.md §3.3), which yields
the module's `AuthResult` (`specialistId`, `email`, `isMaster`,
`isOwner`, `method`). A sealed session resolves with
`method: "session"`, `isMaster: false`, `isOwner: false`, and the
session's `specialistId`/`email`.

The legacy per-request context keys are **retired**, not aliased:

| Retired key        | Replacement                       |
|--------------------|-----------------------------------|
| `c.get("userId")`  | `getAuth(c)?.specialistId`        |
| `c.get("user")`    | `getAuth(c)` (`AuthResult`)       |

`requireAuth` failures return exactly two 401 bodies (auth.md §3.3):

| Condition                                        | Status | Body                                       |
|--------------------------------------------------|--------|--------------------------------------------|
| No session cookie and no/empty bearer header     | 401    | `{"error": "Authentication required"}`     |
| Presented bearer invalid/revoked/expired/disabled| 401    | `{"error": "Invalid or revoked API key"}`  |

`optionalAuth` never 401s: when neither a session nor a valid bearer is
present it calls `next()` with no `eqAuth` set (the unauthenticated free
poll path depends on this).

### 1.3 Session shape

polls' session keeps the module's generic `TSession`. Per auth.md §4.4
the field `userId` is **renamed to `specialistId`**:

```ts
interface PollSession extends SessionBase {
  specialistId: string | null;   // was `userId`
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}
```

Every session consumer reads `specialistId`.

### 1.3a Billing-route guard for null specialistId

`requireAuth` is **generic**: it passes any authenticated principal,
including sessions whose `specialistId` is `null` (the dev-login
anonymous session sealed by `/dev-login` under `E2E_TEST_MODE`, §1.6).
This is intentional — `requireAuth` does not know whether the caller
intends to bill.

Billing-bearing routes — those that call `accountClient.ensureCustomer`,
`accountClient.getBalance`, or `accountClient.meterBilling` using the
session principal's id — **MUST NOT** reach their billing path when
`specialistId` is `null`. Such a session is authenticated but not
authorized to initiate billable work (there is no account record to
charge). The affected routes return **403 Forbidden** immediately:

| Route | Guard |
|-------|-------|
| `POST /api/poll/:resultId/continue` | rejects null `specialistId` with 403 before calling `continuePoll` |
| `POST /api/generate-options`        | rejects null `specialistId` with 403 before any billing call |

403 is chosen over 401 because the request is authenticated (a valid
sealed session was presented); the principal simply lacks authorization
to bill. `requireAuth`'s generic 401 bodies (§1.2) are unchanged.

The guard is implemented as a **small shared helper**
`requireSpecialistId(c)` (not a middleware) that each billing-bearing
route calls at its top, returning a 403 response when
`getAuth(c)?.specialistId` is null.

`POST /api/poll` is not affected: its `optionalAuth` + `!userId` guard
(line 32 of `routes/poll.ts`) already routes null-specialistId sessions
to `handleFreePoll` before any billing path is reached.

### 1.4 OIDC login and sealed sessions

`createOidcAuth<PollSession>` (auth.md §4) mounted publicly. Configuration:

| Option               | Value                                                  |
|----------------------|--------------------------------------------------------|
| `cookieName`         | `"ep_session"` (kept)                                  |
| `auth0Domain`        | `AUTH0_DOMAIN`                                          |
| `auth0ClientId`      | `AUTH0_CLIENT_ID`                                       |
| `auth0ClientSecret`  | `AUTH0_CLIENT_SECRET`                                   |
| `sealSecret`         | `AUTH0_SECRET`                                          |
| `appBaseUrl`         | `APP_BASE_URL`                                          |
| `resolveBaseUrl`     | `resolveOrigin(c.req.url)` against `allowedOrigins`    |
| `defaultRedirect`    | `"/dashboard"`                                          |
| `secureCookies`      | `NODE_ENV !== "development"`                            |
| `e2eTestMode`        | `E2E_TEST_MODE`                                         |
| `logger`             | the service logger (structured JSON, never `console.*`)|
| `onVerifiedIdentity` | the HTTP provision rule below                          |

The mounted routes and their behavior (state cookie, token exchange,
JWKS verification, sealing contract, cookie flags, append semantics) are
the module's — auth.md §4.2–§4.4. polls adds nothing.

**Identity rule (HTTP provision via AccountClient).**
`onVerifiedIdentity` resolves the verified ID-token claims by upserting
the specialist over HTTP (auth.md §6, the only write path — never an
in-process write):

1. `accountClient.createSpecialist({ auth0UserId: claims.sub, email: claims.email })`
   — bearer-only upsert. The response carries `specialist.id` and `is_new`.
2. On `is_new`, grant the welcome credit (auth.md §8 polls row):
   `ensureCustomer({ specialistId, email })` then
   `creditBilling({ specialistId, amountCents: 100,
   idempotencyKey: "welcome-<specialistId>", category: "promotional" })`.
   These are **gated** calls (require `ACCOUNT_INTERNAL_SECRET`). When the
   secret is absent the client throws synchronously; polls **logs a
   warning and skips the welcome credit** — a missing secret never fails
   login.
3. Return the sealed session
   `{ specialistId: specialist.id, auth0UserId: claims.sub,
   email: claims.email, name?, picture? }`.

The welcome credit wire shape is corrected at adoption (auth.md §9
change 7): the new client sends `specialist_id` to
`/api/billing/credit`; the retired client sent `stripe_customer_id`,
which was a wire-level bug.

### 1.5 last_used_at delegation

polls never writes `account.api_keys` (the SELECT-only grant rejects it;
the pre-adoption inline `UPDATE` was dead code). The validator's
`onValidKey` hook calls `AccountClient.touchLastUsed` (auth.md §6.3):
debounced per key hash (60 s default), fire-and-forget gated
`POST /api/keys/touch`. Without `ACCOUNT_INTERNAL_SECRET` the touch is
silently skipped; bearer validation is unaffected.

### 1.6 E2E sessions (auth.md §9 change 7)

When `E2E_TEST_MODE` is set the module mounts `/dev-login` and
`POST /api/auth/test-login`, and **both seal real `ep_session`
sessions**. polls' plain-JSON `test-session-user-id` cookie is
**retired** — nothing reads or writes it. `test-login` seals the
`specialistId`/`email` it is given; `/dev-login` seals an anonymous
(`specialistId: null`) dev session.

---

## 2. AccountClient (the only account write/read-over-HTTP path)

All polls → account traffic goes through the shared
`AccountClient` (auth.md §6), one instance constructed from config:

| Option           | Value                       |
|------------------|-----------------------------|
| `baseUrl`        | `ACCOUNT_BASE_URL`          |
| `apiKey`         | `ACCOUNT_API_KEY`           |
| `internalSecret` | `ACCOUNT_INTERNAL_SECRET` (optional — gated calls refuse without it) |
| `logger`         | the service logger          |

The divergent `lib/account-client.ts` is deleted. Its callers migrate to
module methods:

| Retired polls function          | Module method                                            |
|---------------------------------|----------------------------------------------------------|
| `accountUpsertSpecialist`       | `createSpecialist({ auth0UserId, email })` (bearer-only) |
| `accountProvisionSpecialist`    | `provisionSpecialist({ label, email, creditCents })` (gated) |
| `accountEnsureStripeCustomer`   | `ensureCustomer({ specialistId, email })` (gated)        |
| `accountCreateCreditGrant`      | `creditBilling({ specialistId, amountCents, idempotencyKey, category })` (gated) — sends `specialist_id` |
| `accountSendMeterEvent`         | `meterBilling({ specialistId, costMills, identifier })` (gated) — sends `specialist_id` |
| `accountGetBalance`             | `getBalance(specialistId)` (bearer-only)                 |
| `accountCreateApiKey`           | *not used by polls* — key creation delegated to account service |
| `accountRevokeApiKey`           | *not used by polls* — key revocation delegated to account service |

`getSpecialistById` (`lib/account-billing-reads.ts`) is an account-schema
SELECT used by polls' MCP flow to read a specialist's Stripe customer
handle. It is **not an auth concern** — it lives in the billing-reads
module, behavior unchanged.

> **Wire-level fixes folded in** (auth.md §6.2 / §9 change 7): billing
> `credit` and `meter` send `specialist_id`, not `stripe_customer_id`.
> The retired polls client sent `stripe_customer_id` — a bug.

---

## 3. Environment configuration (auth-relevant only)

| Variable                  | Required | Purpose                                                            |
|---------------------------|----------|--------------------------------------------------------------------|
| `DATABASE_URL`            | yes      | Postgres connection (`polls` role). Underlying client backs the validator. |
| `AUTH0_SECRET`            | yes      | iron-webcrypto seal secret for `ep_session` and the OIDC sealing.  |
| `AUTH0_DOMAIN`            | yes¹     | Auth0 tenant domain for OIDC login.                                |
| `AUTH0_CLIENT_ID`         | yes¹     | Auth0 application client id.                                       |
| `AUTH0_CLIENT_SECRET`     | yes¹     | Auth0 application client secret.                                   |
| `APP_BASE_URL`            | no       | Public origin (OIDC redirect URIs, CORS).                          |
| `ADDITIONAL_ORIGINS`      | no       | Extra allowed origins for `resolveOrigin`.                         |
| `ACCOUNT_BASE_URL`        | yes      | Origin of the account service (AccountClient base).                |
| `ACCOUNT_API_KEY`         | yes      | Bearer layer for account calls (auth.md §6).                       |
| `ACCOUNT_INTERNAL_SECRET` | no       | HMAC layer for gated account writes (auth.md §6.1). Without it the welcome credit and key touches are skipped/fail; bearer auth still works. |
| `E2E_TEST_MODE`           | no       | Mounts the module's sealed `/dev-login` + `/api/auth/test-login`.  |
| `JOBS_BASE_URL`           | yes²     | Origin of the jobs service (`lib/jobs`; formerly `lib/complete`). Feeds the model registry (`/v1/models`) and the queue client. Replaces the deprecated `COMPLETE_BASE_URL`. |
| `COMPLETE_BASE_URL`       | —        | **Deprecated.** Accepted as a logged fallback while the compat window is open (compose passes both). Will be dropped once all deployments carry `JOBS_BASE_URL`. |

²`JOBS_BASE_URL` is accepted if present; `COMPLETE_BASE_URL` is tried second and a deprecation warning is logged. At least one of the two must be set.

¹ Configured `optional` in code today (OIDC is disabled when blank);
env-key renaming is out of scope (auth.md §8).

`ACCOUNT_INTERNAL_SECRET` is a **new optional config entry** added by
this adoption.

---

## 4. Adoption-time behavior changes (auth.md §9, applied to polls)

Everything else is bug-for-bug compatible with the pre-adoption code.

1. Service keys (`specialist_id IS NULL`) now validate on API routes
   (LEFT JOIN replaces the row drop).
2. Auth failures no longer leak the reason — they collapse to the two
   §1.2 bodies.
3. Non-`eqk-` bearer tokens are rejected without a DB query.
4. `last_used_at` becomes accurate (within the debounce window) via the
   delegated touch (§1.5); the dead direct `UPDATE` is gone.
5. polls E2E sessions are iron-sealed under `ep_session`; the plain-JSON
   `test-session-user-id` cookie is retired (§1.6).
6. polls billing calls (`credit`, `meter`) send `specialist_id`, not
   `stripe_customer_id`.
7. Auth paths log structured JSON via the injected logger, never
   `console.*`.

---

## 5. Deletions on adoption (auth.md §8 polls row)

| File                          | Disposition                                                        |
|-------------------------------|--------------------------------------------------------------------|
| `src/routes/auth.ts`          | deleted — OIDC + e2e routes come from `oidc.routes`                 |
| `src/lib/account-client.ts`   | deleted — replaced by the shared `AccountClient`                   |
| `src/lib/account-reads.ts`    | the `lookupApiKeyFromAccount` half deleted (validator replaces it); `getSpecialistById` migrates to a billing-reads module, behavior unchanged |
| `src/lib/auth.ts` (session half) | the iron sealing / `getAuthenticatedUser` / cookie helpers deleted — provided by the module. Non-session exports (if any) are preserved by their importers. |

---

## 6. POST /api/poll synchronous response — model-count fields

The synchronous (non-async) `POST /api/poll` response body includes three
integer fields that describe how many models participated in the poll run:

| Field               | Type    | Definition                                                           |
|---------------------|---------|----------------------------------------------------------------------|
| `models_requested`  | integer | Number of models selected and dispatched for this poll run.          |
| `models_succeeded`  | integer | Number of models that returned a usable result (cast a valid vote).  |
| `models_failed`     | integer | Number of models that errored or timed out without a usable result.  |

**Invariant:** `models_requested == models_succeeded + models_failed`.

These counts are derived from the per-model outcomes computed during poll
execution and written to the `ep_results` row (`models_requested`,
`models_succeeded`, `models_failed` columns). The synchronous handler
reads them from the `PollServiceResult` returned by `executePoll` and
includes them verbatim in the JSON response.

The async path (`async: true`) does not return these counts in the 202
response — the caller must poll `GET /api/results/:id` once the run
completes to read them from the stored row.

---

## 7. Billing (debulk — routing through AccountClient)

polls meters poll cost inline via the shared `AccountClient` it already
carries. All direct Stripe calls have been removed from polls:

- `src/lib/stripe.ts` is **deleted**. polls never calls Stripe directly.
- `continue-poll-service.ts` uses `accountClient.ensureCustomer`,
  `accountClient.getBalance`, and `accountClient.meterBilling`, mirroring
  `poll-service.ts` exactly.
- `routes/internal.ts` is **deleted**. The following endpoints were
  **removed from polls** in the debulk migration — callers must hit the
  account service directly:

  | Removed from polls                               | Account equivalent                              |
  |--------------------------------------------------|-------------------------------------------------|
  | `POST /api/internal/reconcile-meter-events`      | billing is reconciled inline at poll time       |
  | `POST /api/internal/provision`                   | `POST /api/internal/provision` (account)        |
  | `POST /api/internal/topup`                       | `POST /api/internal/topup` (account)            |
  | `POST /api/internal/impersonate`                 | `POST /api/internal/impersonate` (account)      |
  | `GET  /api/internal/impersonate`                 | `GET  /api/internal/impersonate` (account)      |

- The 5-minute `reconcile-meter-events` cron is removed from `index.ts`.
- `CRON_SECRET` and `ADMIN_SECRET` env vars are removed.

`getSpecialistById` in `lib/account-billing-reads.ts` is retained — still
used by the MCP route.

---

## 7a. Interaction-surface registry bridge (debulk_4 #2)

polls' surface modules (`src/surfaces/*_surface.ts`) self-register through
`src/surfaces/registry.ts`. As of the `debulk_4 #2` bridge that local
registry is **no longer the source of truth** for the catalog: it
**delegates storage, listing, OpenAPI collection, and markdown generation
to the neutral `eloquentsurfaces` registry**. This is a *non-migrating
bridge* — the ~43 surface modules are untouched and keep calling the same
`registerSurface({ metadata, openapi?, mount? })` API with a Hono-coupled
`mount(app: Hono)`. Only the registry plumbing under them moved.

**What delegates to `eloquentsurfaces`:**

- `listSurfaces()`, `collectOpenApiPaths()`, and `generateSurfacesMarkdown()`
  are re-exported from `eloquentsurfaces`. The neutral `Map` is the catalog
  source of truth; `GET /api/surfaces`, the aggregated OpenAPI `paths`, and
  the `/llms.txt` Discovery section all read from it. `pattern_id`s are
  preserved exactly (the `_surface` suffix included) — the neutral registry
  stores polls' metadata verbatim, no id rewriting.
- `generateSurfacesMarkdown()` is called with `serviceName = "Eloquent Poll"`
  so the rendered "exposes N interaction surfaces" line is byte-identical to
  the pre-bridge output.

**What stays polls-local (the part the neutral registry cannot carry):**

- The **Hono mount path**. polls' modules supply `mount(app: Hono)` with Hono
  `Context` handlers (`c.json`/`c.text`/`c.header`); the neutral registry's
  `mountAll` expects neutral `RequestContext` handlers and cannot mount them.
  So `registerSurface` stashes each module's Hono `mount` in a polls-local
  map keyed by `pattern_id`, and `mountAllSurfaces(app, config)` replays them
  through the unchanged **activation proxy** (`createActivationProxy` +
  `createSurfaceActivationMiddleware`). Porting the modules onto the neutral
  `SurfaceRouter`/`RequestContext` is the later `b1/b2/b3` work, out of scope
  here.

**Telemetry shape is preserved.** `SurfaceActivationEvent` emitted to polls'
consumers (and asserted by `surface-activation.test.ts`) is produced by polls'
own `src/lib/surface-events.ts` middleware, unchanged. The bridge does **not**
route telemetry through the neutral tracer (`tracer.ts`/`buildActivationEvent`),
which adds `surface_role`/`outcome`/`site_id` fields polls' consumers do not
expect. Telemetry parity is therefore by construction: the same middleware
emits the same event shape on the same mount path.

**Config wiring.** `app.ts` builds a `SurfacesConfig` (`serviceName`,
`baseUrl`, `humanAppPath`) from polls' `config` and threads it into
`mountAllSurfaces`, which makes it available to each module's `mount` via a
`MountContext`. The current Hono-coupled modules ignore it; it is wired now so
the later module migration can read `cfg.baseUrl` instead of importing polls'
`config` singleton.

---

## 7b. Category-B surface migration onto `documentSurface` (debulk_4 #3+)

The **module port** anticipated by §7a/§8 begins with the "Category-B" document
surfaces: modules whose entire body is *metadata + an OpenAPI stanza + a single
GET that serves one document with a `Content-Type` and (usually) a one-day
`Cache-Control`*. These now build that shape from the shared
`documentSurface({ metadata, path, contentType, cacheControl?, body, openapi, extraRoutes? })`
factory in `eloquentsurfaces` instead of hand-rolling the registration, the
`new Response`/`c.json`/`c.text` header ceremony, and the OpenAPI `responses`
block. A thin polls-local adapter (`src/surfaces/_document_surface.ts`,
`registerDocumentSurface`) turns the factory's neutral `SurfaceRegistration`
into the Hono mount the §7a bridge still replays through the activation proxy:
it runs the neutral `mount` against a `SurfaceRouter` backed by the proxied Hono
app via `honoAdapter`, threading the `MountContext` so body builders read
`cfg.baseUrl` instead of polls' `config` singleton.

This is a **byte-parity** migration: served body, response headers
(`Content-Type` verbatim — including the exact charset casing Hono emits — and
`Cache-Control`, or its absence), the aggregated OpenAPI fragment, the
`/api/surfaces` listing, and the `/llms.txt` Discovery section are identical
before and after. `pattern_id`s (the `_surface` suffix included) and each
module's `metadata` are passed through the factory verbatim. The OpenAPI stanza
is supplied as the exact existing paths map (not the factory's synthesized form)
so the response-content media type and descriptions stay unchanged. Batch 1
(`debulk_4 #3`) covers `robots_txt_surface`, `sitemap_xml_surface`,
`api_catalog_surface`, `mcp_server_card_surface`, `agent_skills_index_surface`,
`schema_first_routing_descriptions`, `discovery_metadata_cards` (two routes via
`extraRoutes`), and `machine_readable_recovery_guidance`. Later batches follow
the same shape.

---

## 7c. Category-A/E surface metadata sweep (debulk_4 #6)

The 10 Category-A (metadata-only) and 1 Category-E (declaration-only) surface
modules are converted from self-registering side-effect modules into **plain
exported `SurfaceRegistration` objects** registered explicitly from `index.ts`.

**Category-A (10 modules)** — no `mount`, no `openapi`:
`canonical_api_surface`, `cli_wrapper`, `installable_client_libraries`,
`llms_txt_and_markdown_docs_surface`, `mcp_tool_annotations_surface`,
`mcp_tool_surface`, `package_registry_presence`, `react_web_ui`,
`schema_org_webapi_surface`, `zero_context_invocation`.

Each module changes from:
```ts
import { registerSurface } from "./registry.js";
registerSurface({ metadata: { pattern_id: "...", ... } });
```
to:
```ts
import type { SurfaceRegistration } from "eloquentsurfaces";
export const surface: SurfaceRegistration = {
  metadata: { pattern_id: "...", ... },
};
```

**Category-E (1 module)** — `openapi` but no `mount`:
`free_unauthenticated_quick_poll`. This module also exports `handleFreePoll`
and `getOrCreateAnonymousUser` for use by the poll route; those exports stay.
Only the `registerSurface` side-effect call is replaced by an exported
`SurfaceRegistration` object carrying `metadata` + `openapi`.

**`index.ts` rewrite**: the Cat-A/E modules are gathered into an explicit
ordered array. Each entry is registered via `registerSurface` from
`./registry.js`. The Cat-B document surfaces and Cat-C/D custom-route/header
surfaces continue to self-register via side-effect imports (their modules call
`registerDocumentSurface` or `registerSurface` at import time and are imported
normally; no change to those files).

**Parity guarantee** (`/api/surfaces`, `llms.txt`, `llms-full.txt`, OpenAPI):
every `pattern_id` and all metadata fields are preserved verbatim; registration
order relative to the Cat-B/C/D surfaces is preserved (Cat-A/E are registered
after the side-effect modules execute, matching the original import order in
`index.ts`). Tests must pass with no expected-value changes.

---

## 8. Deferred (0002 migration)

> **Status: deferred.** Everything below is specified during the full
> 0002 migration, not here:
>
> - The interaction-surface **module** port — moving the ~43 surface modules
>   off the Hono-coupled `mount(app)` onto the neutral
>   `SurfaceRouter`/`RequestContext` so polls can mount via
>   `eloquentsurfaces`' own `mountAll`. The registry **storage/listing**
>   already delegates to the neutral registry (§7a); only the mount path and
>   the per-module handler shapes remain polls-local.
> - `principalFromAuth` as `resolvePrincipal` into the surfaces mount
>   (auth.md §7) — polls still passes the anonymous stub until the
>   registry port.
> - The web gate (`createWebGate`) — polls today gates `/dashboard`
>   inline; unifying it onto the module is part of the registry port.
> - Billing, Stripe webhooks, poll lifecycle, MCP transport,
>   model registry, and the drizzle data model.
> - The trinity freeze (`/trinity-commit`): polls cannot honestly freeze
>   while its tests live under `tests/` (66 legacy files) rather than the
>   trinity `test/` layout. The freeze lands with the 0002 migration.
