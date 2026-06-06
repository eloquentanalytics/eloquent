# Account — environment

Account-specific identifiers, credentials, and integration boundaries. For the
shared infrastructure (DigitalOcean, Auth0 tenant, Stripe account, Cloudflare
zones, SSH to the Droplet, where secrets live on disk) see the repo-root
**`/ENVIRONMENT.md`** — this file only carries facts that are unique to the
account service.

---

## Identifiers

| Resource | Value |
|---|---|
| Service name | `account` |
| Local dev port | `3300` |
| Production host | `account.eloquentanalytics.com` (Caddy → `account:3000` inside `eloquent_default` Docker network) |
| Auth0 application | "Eloquent Account", client id `yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV` (callbacks: `https://account.eloquentanalytics.com/api/auth/callback`, `http://localhost:3300/api/auth/callback`; `is_first_party: true`) |
| Stripe webhook endpoint | `we_1TfNyeF3rZgZ4Ssj9J3LdN8F` at `https://account.eloquentanalytics.com/api/webhooks/stripe`, events: `checkout.session.completed` |
| Cloudflare DNS record | A `account.eloquentanalytics.com → 161.35.130.140` (`proxied: false`) |
| Postgres role | `account` |
| Postgres schema | `account` (owned by the `account` role; `search_path = account, public`) |
| Cookie name (sealed session) | `eq_account_session` |
| Internal-gate header | `X-Account-Internal-Auth: t=<unix-ms>,sig=<hex>` |

---

## Env vars consumed at boot

Every variable below is read by `lib/account/src/service.ts` (and `config.ts`)
on container start. Required variables throw at import time if missing — the
container never serves traffic until they're all set.

### Required

| Var | Meaning | Where the value comes from |
|---|---|---|
| `DATABASE_URL` | Postgres connection string for the `account` role | DO managed Postgres |
| `STRIPE_SECRET_KEY` | Stripe API secret for outbound calls | shared with polls/complete (`sk_test_…` locally, `sk_live_…` in prod) |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for inbound Stripe webhooks | created when the webhook endpoint above is created (`whsec_…`) |
| `AUTH0_DOMAIN` | Auth0 issuer + JWKS host | `auth.eloquentanalytics.com` (shared, the custom domain) |
| `AUTH0_CLIENT_ID` | Account's Auth0 application client id | per the "Identifiers" table |
| `AUTH0_CLIENT_SECRET` | Account's Auth0 application secret | Auth0 dashboard or `auth0 apps show <id> --reveal-secrets --json --no-input` |
| `AUTH0_SECRET` | iron-webcrypto password for sealing the `eq_account_session` cookie | shared 64-hex-char value generated once per tenant (`openssl rand -hex 32`) |
| `APP_BASE_URL` | Canonical origin for `redirect_uri` and post-callback returns | `http://localhost:3300` locally, `https://account.eloquentanalytics.com` in prod |

### Optional

| Var | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Local dev uses `3300` to avoid clashing with polls's `3000` |
| `SERVICE_FEE_RATE` | `0.10` | Decimal fee applied to deposits |
| `ACCOUNT_INTERNAL_IP_ALLOWLIST` | empty (gate returns 503) | Comma-separated CIDRs allowed to call internal-gated routes |
| `ACCOUNT_INTERNAL_SECRET` | empty (gate returns 503) | HMAC-SHA256 key the internal gate verifies signatures against |
| `INTERNAL_CLOCK_SKEW_SECONDS` | `300` | Acceptable window for internal-gate `t=` timestamps |
| `INTERNAL_TRUST_PROXY` | `false` | When `true`, read source IP from `X-Forwarded-For` |
| `X402_FACILITATOR_URL` | `https://x402.org/facilitator` (dev) / empty (prod) | x402 deposit verification target |
| `X402_RECEIVE_ADDRESS` | empty | On-chain address that receives USDC deposits |
| `X402_NETWORK` | `base` | x402 chain |
| `X402_ASSET` | `USDC` | x402 asset symbol |
| `ACCOUNT_SERVE_WEB` | `true` | When `false`, the agent shell + human SPA mounts are skipped |
| `E2E_TEST_MODE` | unset | When `true`, `GET /dev-login` + `POST /api/auth/test-login` are exposed; never set in prod |

### docker-compose remapping (production)

The shared `/opt/eloquent/.env` uses **account-prefixed** keys so account's
secrets don't collide with polls's. The compose entry rewrites them to the
unprefixed names the service code expects:

| `.env` key (shared) | Container env (account-local) |
|---|---|
| `ACCOUNT_DATABASE_URL` | `DATABASE_URL` |
| `ACCOUNT_AUTH0_CLIENT_ID` | `AUTH0_CLIENT_ID` |
| `ACCOUNT_AUTH0_CLIENT_SECRET` | `AUTH0_CLIENT_SECRET` |
| `ACCOUNT_STRIPE_WEBHOOK_SECRET` | `STRIPE_WEBHOOK_SECRET` |
| `ACCOUNT_INTERNAL_IP_ALLOWLIST` | `ACCOUNT_INTERNAL_IP_ALLOWLIST` |
| `ACCOUNT_INTERNAL_SECRET` | `ACCOUNT_INTERNAL_SECRET` |

`AUTH0_DOMAIN`, `AUTH0_SECRET`, and `STRIPE_SECRET_KEY` are shared verbatim
with polls/complete and are NOT account-prefixed.

---

## Inbound auth: how callers prove identity to account

Three independent paths, mounted on different routes:

| Path | Routes | Credential | What the middleware does |
|---|---|---|---|
| Web gate (browser) | `GET /`, `GET /app`, `GET /app/` | `eq_account_session` cookie OR `Authorization: Bearer eqk-…` | Unseals the cookie; on miss, looks up the bearer via `lookupApiKey`; on miss, 302 → `/api/auth/login` |
| API auth | `/api/specialists/*`, `/api/keys/*`, `/api/billing/*` | `Authorization: Bearer eqk-…` OR `eq_account_session` cookie | `createAuthMiddleware` — bearer wins when both are present |
| Internal gate | `POST /api/specialists/provision`, `POST /api/specialists/agent`, internal-only billing routes | `X-Account-Internal-Auth: t=<unix-ms>,sig=<hex>` plus source IP in `ACCOUNT_INTERNAL_IP_ALLOWLIST` | `createInternalGate` — verifies HMAC-SHA256 over `"<METHOD>\n<path>\nsha256-hex(rawBody)\n<t>"`, rejects stale timestamps (≥ `INTERNAL_CLOCK_SKEW_SECONDS`) |

Sibling services that call account internal routes (e.g. polls's
`accountUpsertSpecialist`) sign each request with `ACCOUNT_INTERNAL_SECRET`.
The same secret value must be in polls's container env (the polls service
calls it `ACCOUNT_INTERNAL_SECRET` too).

---

## Outbound auth: who account calls

| Target | Path | How account authenticates |
|---|---|---|
| Auth0 token endpoint | `POST https://${AUTH0_DOMAIN}/oauth/token` | OAuth `code` + `client_id` + `client_secret` body |
| Auth0 JWKS | `GET https://${AUTH0_DOMAIN}/.well-known/jwks.json` | none (public) |
| Auth0 logout | `GET https://${AUTH0_DOMAIN}/v2/logout` | none (`client_id` is a query param) |
| Stripe API | `POST https://api.stripe.com/v1/*` (Checkout sessions, credit grants, customers) | `Authorization: Bearer ${STRIPE_SECRET_KEY}` (the `sk_…` key) |
| x402 facilitator | `POST ${X402_FACILITATOR_URL}/verify` (only when a deposit is attempted) | none |

Account does not call polls or complete. It is the *callee* in every
intra-service interaction.

---

## Local dev

```bash
# 1. Local Postgres + dev-only secrets
cat lib/account/.env.local
# DATABASE_URL=postgresql://smsbot:smsbot@localhost:5432/dial
# PORT=3300
# APP_BASE_URL=http://localhost:3300
# AUTH0_DOMAIN=auth.eloquentanalytics.com
# AUTH0_CLIENT_ID=yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV
# AUTH0_CLIENT_SECRET=<from auth0 apps show ... --reveal-secrets>
# AUTH0_SECRET=<openssl rand -hex 32 — any 64-hex value is fine>
# STRIPE_SECRET_KEY=sk_test_… (shared with polls's .env.local)
# STRIPE_WEBHOOK_SECRET=whsec_… (the same value Stripe gives you for the prod
#   webhook also works in test mode against the local server when you use
#   `stripe listen --forward-to localhost:3300/api/webhooks/stripe`)
# E2E_TEST_MODE=true (for `/dev-login` and `oauth:smoke` flows)

# 2. Run
npm run dev --prefix lib/account
curl http://localhost:3300/health

# 3. OAuth smoke
npm run oauth:setup --prefix lib/account     # one-time, headed
npm run oauth:smoke --prefix lib/account     # silent

# 4. The Postgres schema is created on first boot by ensureSchema(); nothing
# to migrate by hand. `smsbot:smsbot@localhost/dial` is the shared local
# Postgres — account creates its tables in `public` there because the local
# DB has no `account` schema. The production deployment uses an `account`
# schema; that divergence is intentional and isolated to `search_path`.
```

## Production

```bash
# Re-establish creds for the prod environment (one-off, after deploy):
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:setup --prefix lib/account

# Then any time:
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:smoke --prefix lib/account
```

The full prod deploy procedure lives in
`lib/account/.claude/skills/deploy-production.md`.

---

## Where account-specific secrets live

| Where | What |
|---|---|
| `lib/account/.env.local` | local-dev values for everything above; gitignored |
| `lib/account/.auth/storage-state.<env>.json` | Playwright storageState dumps captured by `oauth:setup`; gitignored |
| `/opt/eloquent/.env` on the Droplet | production values (account-prefixed keys — see remapping table) |
| Auth0 dashboard | source of truth for `AUTH0_CLIENT_SECRET` (also recoverable via `auth0 apps show yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV --reveal-secrets --json --no-input`) |
| Stripe dashboard | source of truth for `STRIPE_WEBHOOK_SECRET` of webhook `we_1TfNyeF3rZgZ4Ssj9J3LdN8F` |

Account never reads creds from a sibling service's `.env`. Polls's
`/Users/philipodonnell/Projects/eloquentpoll/.env.local` is a useful
known-good reference for the *shared* values (`AUTH0_DOMAIN`, `AUTH0_SECRET`,
`STRIPE_SECRET_KEY`, `CF_API_TOKEN_ZONE_DNS`), not for account-specific ones.
