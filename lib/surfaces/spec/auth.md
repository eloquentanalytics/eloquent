# auth — platform auth module (cross-cutting)

Status: **specified** · Owner decision records: `dev/decisions/0001-account-write-path-hmac.md`
Cross-cutting doc, like `website.md` and `moderation.md` — this is not a
surface pattern. Implementation lives at `lib/surfaces/src/auth/`,
exported as **`eloquentsurfaces/auth`**.

## 1. Purpose and scope

One implementation of platform auth, hosted in lib/surfaces, adopted by
every service. Replaces, per service:

- the hand-rolled bearer-key middleware (6 copies today),
- the Auth0/OIDC + sealed-session stack (5 copies),
- the web-shell login gate (3 copies),
- the account HTTP client (4 divergent implementations),
- the per-service `UPDATE account.api_keys` writes that the SELECT-only
  grants silently reject.

Account remains the **data owner** (its schema, its HTTP write
endpoints). Surfaces hosts the **shared code**. The dependency
direction is fixed — account imports surfaces, never the reverse — so
the canonical logic in `lib/account/src/lib/{keys-crypto,api-keys,session}.ts`
moves here, and account adopts the module like every other service.

Out of scope: tail's whitelist ACL (`tail.whitelist` matching — master
key / token hash / IP, 403 fallback). Tail owns that table and keeps
that middleware locally, but builds it on this module's primitives
(§2 key crypto, §4 OIDC routes, master-key comparison) instead of
private copies.

## 2. Key crypto (canonical)

Lifted verbatim from `lib/account/src/lib/keys-crypto.ts`. Exported as
pure functions:

- `KEY_PREFIX = "eqk-"`
- `generateKey(): string` — `"eqk-" + randomBytes(32).toString("base64url")`
- `hashKey(token: string): string` — SHA-256 of the **full token**
  (prefix included), lowercase hex, no salt. `node:crypto`, not
  `crypto.subtle` (polls' Web-Crypto variant produces identical output
  and is retired).
- `hasKeyPrefix(token: string): boolean` — `startsWith("eqk-")`
- `extractKeyPrefix(key: string): string` — first 8 chars, display only.

## 3. Bearer-key validation

### 3.1 Factory

```ts
createKeyValidator(opts: {
  db: Sql;                       // postgres.js tagged-template client
  schema?: "account" | "";      // "" for account itself (own search_path);
                                 // "account" for every other service
  masterKey?: string;            // ELOQUENT_API_KEY; undefined = no bypass
  masterCallerSpecialistId?: string | null;  // complete only
  cacheTtlMs?: number;           // default 0 (off); complete: 60_000
  onValidKey?: (keyHash: string) => void;  // fire-and-forget touch hook
}): KeyValidator
```

`KeyValidator.validate(token: string): Promise<AuthResult | null>`.

### 3.2 Canonical lookup

Exactly account's `lookupApiKey` semantics (SPEC §5.2 there):

1. `hasKeyPrefix(token)` guard — return null without touching the DB.
   (New for agents/models/lookup/list, which currently hash anything.)
2. `hashKey(token)`, then ONE query — **LEFT JOIN, not INNER**:

```sql
SELECT k.id, k.specialist_id, k.revoked_at, k.expires_at,
       s.email, s.disabled_at AS specialist_disabled_at,
       s.owner_id, o.disabled_at AS owner_disabled_at
FROM <schema>api_keys k
LEFT JOIN <schema>specialists s ON s.id = k.specialist_id
LEFT JOIN <schema>specialists o ON o.id = s.owner_id
WHERE k.key_hash = ${keyHash}
LIMIT 1
```

3. Gates, all collapsing to a single `null` (no reason leakage):
   no row · `revoked_at` set · `expires_at <= now` · specialist
   disabled · owner disabled (only when `specialist_id` is non-null).
4. On success call `onValidKey(keyHash)` fire-and-forget, then return:

```ts
interface AuthResult {
  specialistId: string | null;   // null for service keys and master
  email: string | null;
  isMaster: boolean;
  isOwner: boolean;              // owner_id === null (specialist keys)
  method: "bearer" | "master" | "session";
}
```

Master-key path: exact string equality with `opts.masterKey` (only
when set and non-empty — an unset master key means the bypass does not
exist, never an empty-string comparison), short-circuits before the DB:
`{ specialistId: masterCallerSpecialistId ?? null, email: null,
isMaster: true, isOwner: true, method: "master" }`.

Caching: when `cacheTtlMs > 0`, an in-memory `Map<hash, {result,
expiresAt}>` fronts the query (complete's `CachingKeyStore` pattern).
Revocation via the AccountClient clears the whole cache.

### 3.3 Middleware

```ts
createAuthMiddleware(v: KeyValidator, opts: {
  required?: boolean;            // default true
  sessionSecret?: string;        // accept sealed session cookie too
  cookieName?: string;           //   (account + polls pattern); Bearer wins
  errorBody?: (c) => Response;   // default: 401 {"error":"Invalid or revoked API key"}
}): MiddlewareHandler
```

- `required: true` — single mandatory middleware (everyone but complete).
- `required: false` — resolve-only; the middleware populates `eqAuth` when
  a valid key is present but never rejects an unauthenticated request.
  A consumer service (e.g. complete/jobs) builds its own hard-gate helper
  (e.g. `requireAuth`) on top of `getAuth(c)` to implement a soft/hard
  split — surfaces does not export `requireAuth`.
- On success sets ONE context key: `c.set("eqAuth", AuthResult)`.
  Accessor `getAuth(c): AuthResult | null` is the only sanctioned read.
  The legacy per-service keys (`specialistId`, `callerSpecialistId`,
  `userId`, `isOwner`, `isMaster`, `eqAuthorized`) are migrated at
  adoption, not aliased.
- Missing/malformed header and every validation failure return the
  same body: `{ "error": "Authentication required" }` (no header) or
  `{ "error": "Invalid or revoked API key" }` (bad token), status 401.
  `errorBody` lets complete keep its OpenAI envelope
  (`{"error":{"message":"Unauthorized","type":"authentication_error",...}}`).

### 3.4 last_used_at

No service ever writes `account.api_keys` directly. The standard
`onValidKey` wiring is `accountClient.touchLastUsed(keyHash)` (§6),
which debounces client-side (default once per 60s per hash) and POSTs
to account's gated touch endpoint. Account itself wires a local
fire-and-forget `UPDATE … WHERE key_hash = …` instead (it owns the
table). Both are fire-and-forget: a failed touch never fails a request.

## 4. OIDC login + sealed sessions

### 4.1 Factory

```ts
createOidcAuth<TSession extends SessionBase>(opts: {
  cookieName: string;            // "eq_<svc>_session"
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  sealSecret: string;            // AUTH0_SECRET (shared tenant key)
  appBaseUrl: string;
  resolveBaseUrl?: (c) => string; // polls: resolveOrigin(req.url) vs allowedOrigins
  defaultRedirect?: string;      // "/app/" (polls: "/dashboard")
  secureCookies: boolean;
  e2eTestMode?: boolean;         // mounts /dev-login + /api/auth/test-login
  logger?: Logger;               // surfaces createLogger; never console.*
  onVerifiedIdentity: (claims, ctx) => Promise<TSession | { redirect: string }>;
  onSessionCreated?: (session, claims, ctx) => Promise<void>;  // fire-and-forget
})
```

Returns `{ routes: Hono, getSession(c): Promise<TSession | null>,
sealSession, unsealSession }`.

### 4.2 The dance (identical in all five copies today; preserved)

- `GET /api/auth/login` — state = `nanoid()` (21 chars) in an
  `oauth_state` cookie (Max-Age 600, same flags as session); optional
  `returnTo` (relative paths only) in `oauth_return_to`; 302 to
  `https://<domain>/authorize?response_type=code&client_id=…&redirect_uri=<base>/api/auth/callback&scope=openid profile email&state=…`.
  No nonce, no PKCE (status quo; adding PKCE is a future change made
  once here instead of five times).
- `GET /api/auth/callback` — state must byte-equal the cookie; token
  exchange `POST https://<domain>/oauth/token` (JSON, grant_type
  authorization_code); verify `id_token` with `jwtVerify` against the
  remote JWKS (`/.well-known/jwks.json`, one `createRemoteJWKSet` per
  factory), issuer `https://<domain>/`, audience = clientId; claims
  read from the ID token only (no /userinfo call). Then
  `onVerifiedIdentity`; a `{redirect}` return 302s without a session
  (agents/models' unknown-user → account login). Otherwise seal, set
  cookie, fire `onSessionCreated`, 302 to returnTo/defaultRedirect.
- `GET /api/auth/logout` — clear cookie, 302 to
  `https://<domain>/v2/logout?client_id=…&returnTo=<resolved base>`.
- `GET /api/auth/me` — unseal; 200 session JSON (minus internal
  fields) or 401.

### 4.3 Sealing contract

iron-webcrypto with `iron.defaults` (AES-256-CBC + HMAC-SHA256),
`ttl: 604800 * 1000`, password = `sealSecret` verbatim. Cookie:
`Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` plus `; Secure` iff
`secureCookies`. Every Set-Cookie MUST use append semantics — Hono's
`c.header(..., { append: true })` or `res.headers.append` — the
replace-default caused polls' redirect-loop bug and is a contract item.

`secureCookies` is computed by the service (account/agents/models/
tail: `NODE_ENV === "production"`; polls today: `!== "development"`)
— the module takes the boolean, normalizing the policy is the
adopting service's call.

E2E routes are mounted only when `e2eTestMode` and always seal real
sessions — polls' plain-JSON `test-session-user-id` cookie is retired.

### 4.4 Session shape

```ts
interface SessionBase {
  specialistId: string | null;  // null where no specialist concept (tail)
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}
```

polls' `userId` renames to `specialistId` at adoption. tail drops its
redundant `createdAt`/`expiresAt` (iron's TTL governs).

### 4.5 Hook inventory (per the OIDC catalog)

| Service | onVerifiedIdentity | onSessionCreated |
|---|---|---|
| account | in-process `upsertSpecialist` (own DB) | — |
| agents | SELECT `account.specialists` (owner rows); miss → `{redirect: accountBaseUrl + "/api/auth/login"}` | `autoWhitelistOwner` (surfaces hook, fire-and-forget) |
| models | same as agents | same as agents |
| tail | bare identity passthrough (`specialistId: null`) | native upsert into `tail.whitelist` when email matches `TAIL_OWNER_EMAIL` (24 h expiry, `is_auto`) |
| polls | HTTP `provisionSpecialist` via AccountClient; welcome credit on `is_new` | — |

## 5. Web gate

```ts
createWebGate(opts: {
  validator: KeyValidator;       // same instance as the API middleware
  sessionSecret: string;
  cookieName: string;
  gatedPaths?: string[];         // default ["/", "/app", "/app/"]
  loginPath?: string;            // default "/api/auth/login"
}): MiddlewareHandler
```

Order, per the existing triplicated contract: non-gated paths pass
through; Bearer token → `validator.validate` (no inline SQL —
account's helper-based version is the model, agents/models' inline
copies are retired); valid sealed session cookie; otherwise 302 to
`<loginPath>?returnTo=<encodeURIComponent(path)>`. Success sets the
same `eqAuth` context key as §3.3. Because the gate shares the
service's validator, master-key acceptance at the gate follows the
service's API-auth config (a deliberate unification; today's copies
reject master keys at the gate only because they re-embed the SQL
without the bypass).

## 6. AccountClient (the only write path — decision 0001)

```ts
new AccountClient(opts: {
  baseUrl: string;               // http://account:3000 in-network
  apiKey: string;                // ACCOUNT_API_KEY — bearer layer
  internalSecret?: string;       // ACCOUNT_INTERNAL_SECRET — HMAC layer
  touchDebounceMs?: number;      // default 60_000
  fetchImpl?: typeof fetch;
  logger?: Logger;
})
```

### 6.1 HMAC signing (byte-exact to `internal-gate.ts`)

For every **gated** endpoint the client sends both layers:
`Authorization: Bearer <apiKey>` AND

```
t         = Date.now()                            // integer unix ms
bodyHash  = sha256_hex(raw body bytes)            // empty body = hash of 0 bytes
canonical = METHOD + "\n" + pathname+search + "\n" + bodyHash + "\n" + t
sig       = hmac_sha256_hex(internalSecret, canonical)   // lowercase hex
X-Account-Internal-Auth: t=<t>,sig=<sig>
```

Path is `new URL(url).pathname + url.search` — query string included,
host and fragment excluded. The gate verifies with ±300 s default skew
(`INTERNAL_CLOCK_SKEW_SECONDS`), constant-time compare, and an IP
allowlist checked before the signature — a client with a valid secret
still fails from a non-allowlisted address. Calling a gated method
without `internalSecret` configured throws synchronously
(`AccountClientError(0, "internal secret not configured")`) — never
sends a doomed request.

### 6.2 Endpoint coverage

Gated (bearer + HMAC): `POST /api/specialists/provision` ·
`POST /api/specialists/agent` · `POST /api/specialists/:id/disable` ·
`POST /api/specialists/:id/enable` · `POST /api/billing/ensure-customer` ·
`POST /api/billing/meter` · `POST /api/billing/credit` ·
`POST /api/billing/holds` · `POST /api/billing/holds/:id/settle` ·
`POST /api/billing/holds/:id/release` · `POST /api/keys/touch` (new, §6.4).

Bearer-only: `POST /api/specialists` · `POST /api/specialists/wallet` ·
`GET /api/specialists/:id` · `GET /api/billing/balance/:id` ·
`POST|GET /api/specialists/:id/keys` ·
`DELETE /api/specialists/:id/keys/:keyId` · `POST|GET /api/keys` ·
`DELETE /api/keys/:id` (new, §6.4).

Method names and typed request/response shapes follow account's route
schemas; the catalog of all 19 is the test fixture list. Wire-level
fixes folded in (these are bugs today, not behavior to preserve):
billing `credit`/`meter` send `specialist_id` (polls sends
`stripe_customer_id` — broken); service-key revoke targets
`DELETE /api/keys/:id` (complete calls it; account must add it);
the dead `bearer?` param (agents) and dead `apiKey` config (models)
do not survive.

Cross-cutting: `X-Request-Id` propagation on every call (polls/complete
pattern); errors throw `AccountClientError(status, message)`; no
retries in v1; structured outbound logging via the injected logger.

### 6.3 touchLastUsed

`touchLastUsed(keyHash: string): void` — synchronous fire-and-forget.
Debounced per-hash (`touchDebounceMs`); when due, POSTs
`{ key_hash }` to gated `POST /api/keys/touch`. Failures are logged
at debug and never propagate. Consequence: `last_used_at` granularity
equals the debounce window.

### 6.4 Account-side additions (implemented in lib/account, specced here for the contract)

- `POST /api/keys/touch` — internal gate; body `{ key_hash: string }`;
  calls the existing `touchLastUsed(sql, hash)` lib fn; 200
  `{ touched: true }` (idempotent, unknown hash still 200).
- `DELETE /api/keys/:id` — bearer; revokes **service keys only**
  (`specialist_id IS NULL`); 200 `{ revoked: true }` | 404.

## 7. Principal bridging

`principalFromAuth(c): Principal` — reads `eqAuth`:
`specialistId` present → `{ kind: "agent", id: specialistId }`;
master → `{ kind: "agent", id: "master" }`; else `{ kind: "anonymous" }`.
Every service passes this as `resolvePrincipal` to `mountAll`, ending
the six-service anonymous stub: `surface_activation` events carry
`user_id` everywhere, matching what account alone does today.

## 8. Adoption map

Per service, the module replaces (delete on adoption):

| Service | Deleted files | Module config notes |
|---|---|---|
| account | `lib/keys-crypto.ts`, `lib/api-keys.ts` (lookup half), `lib/session.ts`, `middleware/auth.ts`, `middleware/web-gate.ts`, `routes/auth.ts` | `schema: ""`; local-DB touch; in-process upsert hook; e2eTestMode |
| agents | `middleware/auth.ts`, `middleware/web-gate.ts`, `routes/auth.ts`, `lib/session.ts`, `lib/account-client.ts` | gains `isMaster`; SELECT-or-redirect hook; autoWhitelistOwner |
| models | same five files | identical to agents |
| lookup | `middleware/auth.ts` | bearer-only service (no OIDC/web gate today) |
| list | `middleware/auth.ts` | same as lookup |
| complete | `auth/keys.ts`, `auth/store.ts`, `auth/account-store.ts`, `auth/cache.ts`, `auth/account-client.ts`, middleware | soft/hard split; OpenAI errorBody; cache 60 s; masterCallerSpecialistId |
| tail | `routes/auth.ts`, `lib/session.ts` (OIDC half) | keeps whitelist middleware, builds on §2/§4; `specialistId: null` sessions |
| polls | `routes/auth.ts`, `lib/auth.ts` (session half), `lib/account-reads.ts`, `lib/account-client.ts` | `ep_session` name kept; resolveBaseUrl; welcome-credit hook; sealed test sessions |

Env vars are inputs, not constants — tail keeps `TAIL_AUTH0_CLIENT_ID`/
`_SECRET`, everyone else `AUTH0_CLIENT_ID`/`_SECRET`; renaming env keys
is out of scope (deploy `.env` untouched).

## 9. Deliberate behavior changes

Adopting services change behavior in these enumerated ways (everything
else is bug-for-bug compatible):

1. Service keys (`specialist_id IS NULL`) validate in agents, models,
   lookup, list (LEFT JOIN replaces INNER JOIN).
2. Auth failures stop leaking the reason in agents, models, lookup,
   list (collapse to one 401 body, account's design).
3. Non-`eqk-` bearer tokens are rejected without a DB query everywhere.
4. `last_used_at` becomes accurate (within the debounce window) for
   traffic through complete, agents, models, lookup, list, polls —
   today it only updates on account-direct traffic.
5. agents gains `isMaster` in its auth context.
6. The web gate accepts the master key wherever the API middleware does.
7. polls E2E sessions are iron-sealed; polls billing calls send
   `specialist_id`; complete's service-key revoke hits a real route.
8. agents/models auth paths log structured JSON via the injected
   logger instead of `console.error`.

## 10. Test contract (what lib/surfaces/test/auth must pin)

- **Key crypto:** known-answer vectors — `hashKey("eqk-test")` =
  the SHA-256 hex of those bytes; prefix guard; 8-char display prefix.
- **HMAC:** known-answer test for the §6.1 recipe (fixed secret, t,
  body) byte-equal to a signature verified by an actual
  `createInternalGate` instance; query-string inclusion; empty-body
  hash; skew rejection both directions; constant-length compare
  (odd-length hex rejected).
- **Validator:** LEFT-JOIN service-key acceptance; each gate collapses
  to null; master-key bypass incl. unset-vs-empty distinction;
  `masterCallerSpecialistId` attribution; cache TTL honored and
  cleared on revoke; `onValidKey` fired once per validation,
  debounce handled by the client not the validator.
- **OIDC:** state mismatch 403s; relative-only returnTo; seal/unseal
  round-trip incl. TTL expiry; cookie flag string exact match (and
  append semantics — two Set-Cookie headers survive); `{redirect}`
  short-circuit from onVerifiedIdentity; onSessionCreated failure does
  not fail the callback; e2e routes absent unless enabled, sealed when
  present.
- **Web gate:** path gating table; Bearer-beats-cookie precedence;
  redirect carries returnTo; shares validator behavior (master key,
  service key).
- **AccountClient:** gated methods refuse to run without
  internalSecret; signature matches gate verification for every gated
  endpoint shape; touch debounce (two calls within window → one HTTP
  request); X-Request-Id propagation; AccountClientError surfaces
  status + message; `DELETE /api/keys/:id` 404 → null (complete's
  contract).
- **Principal:** the three mappings of §7.
