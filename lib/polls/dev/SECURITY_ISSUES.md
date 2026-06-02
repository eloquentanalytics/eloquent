# Security Audit: Eloquent Poll

Audit date: 2026-03-29
Stack: Hono + Auth0 + Stripe + Neon Postgres + Drizzle ORM + Cloudflare R2 + OpenRouter

Findings are deduplicated across four audit passes (auth/middleware, payments, database/secrets, LLM abuse) and prioritized by a combined effort/impact score. Impact measures damage if exploited. Effort measures developer time to fix.

---

## Priority Matrix

| # | Finding | Impact | Effort | Fix |
|---|---------|--------|--------|-----|
| 1 | [CRON_SECRET empty = internal endpoint bypass](#1-cron_secret-empty--internal-endpoint-bypass) | CRITICAL | 5 min | One-line guard |
| 2 | [E2E_TEST_MODE has no production safeguard](#2-e2e_test_mode-has-no-production-safeguard) | CRITICAL | 5 min | Startup check |
| 3 | [OAuth state parameter never verified (login CSRF)](#3-oauth-state-parameter-never-verified-login-csrf) | HIGH | 30 min | Cookie + check |
| 4 | [Session cookie missing Secure flag](#4-session-cookie-missing-secure-flag) | HIGH | 5 min | One token |
| 5 | [AUTH0_SECRET marked optional (can be empty)](#5-auth0_secret-marked-optional) | HIGH | 5 min | Change to required |
| 6 | [STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET optional](#6-stripe-secrets-optional) | HIGH | 5 min | Change to required |
| 7 | [MCP endpoint uses auth0UserId as API key](#7-mcp-endpoint-uses-auth0userid-as-api-key) | HIGH | 2 hr | API key table |
| 8 | [MCP poll_question bypasses all billing](#8-mcp-poll_question-bypasses-all-billing) | HIGH | 1 hr | Mirror poll.ts checks |
| 9 | [No rate limiting on any endpoint](#9-no-rate-limiting-on-any-endpoint) | HIGH | 2 hr | Middleware + store |
| 10 | [No max_tokens on LLM calls](#10-no-max_tokens-on-llm-calls) | HIGH | 1 hr | dialai change |
| 11 | [TOCTOU race condition on balance check](#11-toctou-race-condition-on-balance-check) | HIGH | 2 hr | Semaphore or reserve |
| 12 | [system_prompt unvalidated (no length, replaces default)](#12-system_prompt-unvalidated) | MEDIUM | 15 min | Length cap + sandwich |
| 13 | [JWT id_token not cryptographically verified](#13-jwt-id_token-not-cryptographically-verified) | MEDIUM | 1 hr | jose library |
| 14 | [Public result endpoints expose all users' data](#14-public-result-endpoints-expose-all-users-data) | MEDIUM | 30 min | Auth or visibility flag |
| 15 | [Missing HSTS, CSP, Permissions-Policy headers](#15-missing-security-headers) | MEDIUM | 15 min | secureHeaders() |
| 16 | [Error responses leak internal details](#16-error-responses-leak-internal-details) | MEDIUM | 10 min | Remove details field |
| 17 | [No payment_status check before credit grant](#17-no-payment_status-check-before-credit-grant) | MEDIUM | 10 min | One conditional |
| 18 | [No cross-validation of amount vs credit in webhook](#18-no-cross-validation-of-amount-vs-credit-in-webhook) | MEDIUM | 10 min | One assertion |
| 19 | [Production Stripe keys in .env.local comments](#19-production-stripe-keys-in-envlocal-comments) | MEDIUM | 5 min | Delete lines |
| 20 | [npm audit: path-to-regexp ReDoS (HIGH)](#20-npm-audit-vulnerabilities) | MEDIUM | 15 min | npm audit fix |
| 21 | [No webhook event-level idempotency tracking](#21-no-webhook-event-level-idempotency) | LOW | 1 hr | Event ID table |
| 22 | [No Zod validation on HTTP endpoints](#22-no-zod-validation-on-http-endpoints) | LOW | 1 hr | Zod schemas |
| 23 | [amount_cents accepts floats](#23-amount_cents-accepts-floats) | LOW | 5 min | Math.floor |
| 24 | [R2 configured but unused](#24-r2-configured-but-unused) | LOW | 10 min | Remove dead config |

---

## Detailed Findings

### 1. CRON_SECRET empty = internal endpoint bypass

**Impact: CRITICAL | Effort: 5 min**

`src/config.ts:54` declares `CRON_SECRET` as `optional()`. When empty, the auth check in `src/routes/internal.ts:12`:

```typescript
if (auth !== `Bearer ${config.CRON_SECRET}`)
```

becomes `auth !== "Bearer "`. Any request with `Authorization: Bearer ` (empty token) passes.

**Fix:**
```typescript
// src/routes/internal.ts:12
if (!config.CRON_SECRET || auth !== `Bearer ${config.CRON_SECRET}`) {
```

---

### 2. E2E_TEST_MODE has no production safeguard

**Impact: CRITICAL | Effort: 5 min**

When `E2E_TEST_MODE=true`:
- `src/lib/auth.ts:40-48` -- auth bypassed entirely via unsigned client cookie
- `src/routes/poll.ts:33-42` -- all billing/balance checks skipped
- `src/routes/balance.ts:16-22` -- returns fake $50 balance
- `src/routes/auth.ts:168-186` -- test-login accepts arbitrary user_id/email

No guard prevents this from being set in production.

**Fix:** Add to `src/config.ts` or `src/index.ts` startup:
```typescript
if (config.E2E_TEST_MODE && process.env.NODE_ENV === "production") {
  throw new Error("E2E_TEST_MODE must not be enabled in production");
}
```

---

### 3. OAuth state parameter never verified (login CSRF)

**Impact: HIGH | Effort: 30 min**

`src/routes/auth.ts:18` generates a `state` via `nanoid()` but never stores it. `src/routes/auth.ts:30` callback never checks `c.req.query("state")`. An attacker can craft a link that completes OAuth and logs the victim into the attacker's account.

**Fix:** Set `state` in an HttpOnly cookie before redirect. In the callback, compare `c.req.query("state")` against the cookie value. Delete the cookie after verification.

---

### 4. Session cookie missing Secure flag

**Impact: HIGH | Effort: 5 min**

`src/lib/auth.ts:57` sets cookies without `Secure`:
```
Set-Cookie: ep_session=...; Path=/; HttpOnly; SameSite=Lax; Max-Age=...
```

In production, the cookie can be sent over HTTP if a user hits the non-HTTPS URL before redirect.

**Fix:** Append `; Secure` when `NODE_ENV === "production"`. Apply to all Set-Cookie calls (lines 57, 61, 163, 183).

---

### 5. AUTH0_SECRET marked optional

**Impact: HIGH | Effort: 5 min**

`src/config.ts:29` -- `AUTH0_SECRET: optional("AUTH0_SECRET")`. If empty, `iron-webcrypto` seal/unseal will use an empty key. Session forgery becomes trivial.

**Fix:** Change to `required("AUTH0_SECRET")` or add a minimum-length check at startup.

---

### 6. Stripe secrets optional

**Impact: HIGH | Effort: 5 min**

`src/config.ts:41-44` -- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METER_ID`, `STRIPE_PRICE_ID` are all `optional()`. The app starts without them and fails unpredictably at runtime. An empty `STRIPE_WEBHOOK_SECRET` could weaken signature verification.

**Fix:** Change to `required()` for `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` at minimum. Or add a runtime guard in the webhook handler:
```typescript
if (!config.STRIPE_WEBHOOK_SECRET) return c.json({ error: "Webhook not configured" }, 503);
```

---

### 7. MCP endpoint uses auth0UserId as API key

**Impact: HIGH | Effort: 2 hr**

`src/routes/mcp.ts:134-148` -- The Bearer token for MCP auth is the raw `auth0_user_id` (e.g., `google-oauth2|123456`). Auth0 user IDs are not secrets and can be guessed or leaked.

**Fix:** Create an `api_keys` table with hashed keys. Generate a proper API key per user. The MCP handler looks up by hash.

---

### 8. MCP poll_question bypasses all billing

**Impact: HIGH | Effort: 1 hr**

`src/routes/mcp.ts:26-57` -- The `poll_question` tool calls `runPoll()` directly without:
- `ensureStripeCustomer()`
- `getEffectiveBalance()` check
- `sendMeterEvent()` after completion

Authenticated MCP users run unlimited polls at zero cost.

**Fix:** Extract the billing logic from `src/routes/poll.ts:33-96` into a shared function and call it from both the HTTP handler and the MCP tool.

---

### 9. No rate limiting on any endpoint

**Impact: HIGH | Effort: 2 hr**

Zero rate limiting exists anywhere. Attack vectors:
- Unauthenticated endpoint spam (results, health, auth)
- Authenticated poll spam (denial-of-wallet even with balance check due to concurrency)
- Webhook flooding (DoS via CPU-intensive HMAC verification)

**Fix:** Add rate limiting middleware. Suggested limits:
| Endpoint | Limit |
|----------|-------|
| `/api/poll` | 5/min per user |
| `/api/auth/login` | 10/min per IP |
| `/api/checkout` | 5/min per user |
| `/api/webhooks/stripe` | 100/min per IP |
| `/api/results/*` | 60/min per IP |
| `/api/mcp` | 10/min per user |

Use `hono-rate-limiter` or a simple in-memory Map with sliding windows. Redis if you need persistence across deploys.

---

### 10. No max_tokens on LLM calls

**Impact: HIGH | Effort: 1 hr**

`dialai`'s `callLlm()` sends requests without `max_tokens`. Each model can return its maximum output (up to 16K tokens). A prompt designed to elicit verbose output multiplied by 4 calls (3 proposers + 1 synthesizer) creates massive cost.

**Fix:** Add `max_tokens` parameter to `callLlm()` in dialai, or set it at the OpenRouter route level. Suggested caps:
- Proposers: 2048 tokens
- Synthesizer: 1024 tokens

---

### 11. TOCTOU race condition on balance check

**Impact: HIGH | Effort: 2 hr**

`src/routes/poll.ts:37-42` checks balance, then `poll.ts:85-96` records cost after LLM calls complete. Concurrent requests all pass the check before any cost is recorded. A user with $1 balance can fire 50 concurrent polls and spend $50+ of OpenRouter credits.

**Fix options:**
1. Per-user mutex/semaphore: serialize poll requests per user (simplest)
2. Optimistic reservation: atomically decrement an estimated cost before making LLM calls, refund the difference after
3. Combine with rate limiting (#9) to limit concurrency

---

### 12. system_prompt unvalidated

**Impact: MEDIUM | Effort: 15 min**

`src/routes/poll.ts:15` -- `system_prompt` has no length limit. It replaces the default system instruction entirely (`src/lib/dial/evaluate.ts:73-75`). An attacker can:
- Send a 100KB system_prompt, multiplied across 4 LLM calls = denial-of-wallet
- Override safety instructions via prompt injection

MCP has the same issue: `src/routes/mcp.ts:23` -- `z.string().optional()` with no `.max()`.

**Fix:**
1. Add length cap: `if (system_prompt && system_prompt.length > 500) return 400`
2. Sandwich the user's prompt instead of replacing the default:
```typescript
const sysMsg = systemPrompt
  ? `You are a knowledgeable AI assistant.\n\nAdditional context: ${systemPrompt}\n\nProvide a thorough, well-reasoned answer.`
  : "You are a knowledgeable AI assistant. Provide a thorough, well-reasoned answer.";
```

---

### 13. JWT id_token not cryptographically verified

**Impact: MEDIUM | Effort: 1 hr**

`src/routes/auth.ts:58-64` decodes the JWT payload by splitting on `.` and base64-decoding. No signature verification against Auth0's JWKS. The token comes from Auth0 over HTTPS (mitigating factor), but this violates JWT best practices.

**Fix:** Use the `jose` library to verify signature, audience, issuer, and expiry:
```typescript
import { jwtVerify, createRemoteJWKSet } from "jose";
const JWKS = createRemoteJWKSet(new URL(`https://${config.AUTH0_DOMAIN}/.well-known/jwks.json`));
const { payload } = await jwtVerify(tokens.id_token, JWKS, {
  issuer: config.AUTH0_ISSUER_BASE_URL + "/",
  audience: config.AUTH0_CLIENT_ID,
});
```

---

### 14. Public result endpoints expose all users' data

**Impact: MEDIUM | Effort: 30 min**

- `src/routes/results.ts:9` -- `GET /api/results/recent` returns last 5 results from ALL users (no auth)
- `src/routes/results.ts:28` -- `GET /api/results/:resultId` returns any result by ID (no ownership check)

Result IDs (`EP-YYYY-MM-DD-XXXXXX`) are leaked on the homepage and have limited entropy (6-char nanoid per day).

**Fix options:**
1. Require auth and scope queries with `WHERE userId = authenticatedUser`
2. Add a `public` boolean column to results -- only show public results without auth
3. At minimum, remove PII (cost, user info) from unauthenticated responses

---

### 15. Missing security headers

**Impact: MEDIUM | Effort: 15 min**

`src/app.ts:24-30` sets some headers but is missing:
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` (HSTS)
- `Content-Security-Policy` (XSS protection)
- `Permissions-Policy` (restrict browser APIs)

**Fix:** Replace the manual middleware with Hono's built-in:
```typescript
import { secureHeaders } from "hono/secure-headers";
app.use("*", secureHeaders({
  strictTransportSecurity: "max-age=31536000; includeSubDomains",
  contentSecurityPolicy: { /* configure per your needs */ },
}));
```

---

### 16. Error responses leak internal details

**Impact: MEDIUM | Effort: 10 min**

`src/routes/poll.ts:113-116` and `src/routes/mcp.ts:53` return `err.message` to the client. This can leak database errors, API error details, or internal paths.

**Fix:** Remove the `details` field from error responses in production:
```typescript
return c.json({ error: "Poll execution failed" }, 500);
```
Log the full error server-side only.

---

### 17. No payment_status check before credit grant

**Impact: MEDIUM | Effort: 10 min**

`src/routes/webhooks.ts:24-36` processes `checkout.session.completed` without checking `session.payment_status === "paid"`. For async payment methods, the event can fire before payment settles.

**Fix:**
```typescript
if (session.payment_status !== "paid") {
  console.log(`Skipping unpaid session: ${session.id}`);
  break;
}
```

---

### 18. No cross-validation of amount vs credit in webhook

**Impact: MEDIUM | Effort: 10 min**

The webhook handler trusts `metadata.credit_amount_cents` without comparing it to `session.amount_total`. A defensive check prevents granting credits that exceed the actual payment.

**Fix:**
```typescript
const expectedGross = Math.round(creditAmountCents * (1 + config.SERVICE_FEE_RATE));
if (session.amount_total < expectedGross) {
  console.error(`Amount mismatch: session ${session.id}`);
  break;
}
```

---

### 19. Production Stripe keys in .env.local comments

**Impact: MEDIUM (local) | Effort: 5 min**

`.env.local:43-46` contains commented-out `sk_live_...` and `whsec_...` production keys. If this file is ever shared, copied, or included in a backup, production keys are exposed.

**Fix:** Delete the commented-out production keys from `.env.local`. Add `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` and `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md` to `.gitignore` (they contain real resource IDs and secrets).

---

### 20. npm audit vulnerabilities

**Impact: MEDIUM | Effort: 15 min**

`npm audit` reports 11 vulnerabilities:
- **HIGH:** `path-to-regexp` 8.0.0-8.3.0 -- ReDoS via sequential optional groups. This powers URL routing.
- **MODERATE:** `esbuild` (dev only), `fast-xml-parser` (via unused `@aws-sdk/client-s3`)

**Fix:** `npm audit fix`. If `path-to-regexp` can't auto-fix, check if a newer Hono version resolves it.

---

### 21. No webhook event-level idempotency

**Impact: LOW | Effort: 1 hr**

`src/routes/webhooks.ts` does not track processed Stripe event IDs. The credit grant has its own idempotency check via metadata, but it has a race condition (read-then-write without locking) and doesn't handle pagination for customers with many grants.

**Fix:** Create a `processed_events` table. Before processing any webhook event, check if `event.id` exists. Insert it atomically before processing. This also fixes the credit grant race condition.

---

### 22. No Zod validation on HTTP endpoints

**Impact: LOW | Effort: 1 hr**

Only the MCP endpoint uses Zod. HTTP routes (`/api/poll`, `/api/checkout`) use TypeScript type assertions (`as`) which provide zero runtime validation.

**Fix:** Add Zod schemas to all endpoints that accept request bodies. Use Hono's `zValidator` middleware.

---

### 23. amount_cents accepts floats

**Impact: LOW | Effort: 5 min**

`src/routes/checkout.ts:9-10` -- `amount_cents` is not validated as an integer. `100.5` passes the range check.

**Fix:**
```typescript
const amountCents = Math.floor(body.amount_cents ?? 0);
```

---

### 24. R2 configured but unused

**Impact: LOW | Effort: 10 min**

`src/config.ts:48-51` loads R2 credentials. `@aws-sdk/client-s3` is in `package.json`. No code uses either. The credentials are loaded into memory for no reason, and the `fast-xml-parser` vulnerability (#20) comes through this unused dependency.

**Fix:** Remove R2 config entries and `@aws-sdk/client-s3` from `package.json`. Re-add when file upload is implemented.

---

## Recommended Fix Order

For maximum security improvement with minimum effort, fix in this order:

**Phase 1 -- Quick wins (30 min, fixes 8 issues):**
Issues #1, #2, #4, #5, #6, #16, #19, #23

These are all one-line or few-line changes that close critical and high-severity gaps.

**Phase 2 -- Auth hardening (1 hr):**
Issues #3, #15, #17, #18

OAuth CSRF fix, security headers, and Stripe webhook validation.

**Phase 3 -- Abuse prevention (3 hr):**
Issues #9, #10, #12

Rate limiting, max_tokens, and system_prompt validation. These prevent denial-of-wallet attacks.

**Phase 4 -- Architectural fixes (4 hr):**
Issues #7, #8, #11, #14

MCP auth overhaul, billing parity, race condition fix, and result access control.

**Phase 5 -- Cleanup (2 hr):**
Issues #13, #20, #21, #22, #24

JWT verification, dependency audit, event idempotency, Zod validation, dead code removal.

---

## What's Already Good

Credit where due -- these are done right:

- Stripe webhook uses `constructEvent()` with raw body (not parsed JSON)
- Credit amounts computed server-side; client cannot set arbitrary charge
- Full webhook payloads are not logged
- CORS is scoped to `APP_BASE_URL` (not `*`)
- Session cookies are `HttpOnly` and `SameSite=Lax`
- All SQL queries use Drizzle's parameterized query builder (no injection)
- OpenRouter API key never appears in client-side code
- Database primary keys use UUIDs
- `.env.local` is in `.gitignore`
- `dotenv` only loads in non-production
- `dialai` redacts the Authorization header in audit logs
