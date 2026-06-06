# Skill: Deploy Eloquent Account to Production (DigitalOcean)

Use this skill when the user asks to deploy the account service to production, cut a release for `account.eloquentanalytics.com`, verify a production deploy of account, or when changing `lib/account/src/schema.ts`, the `account` block in `docker-compose.yml`, the Auth0 application config, or the prod URL.

This is the Claude Code skill only. There is no Cursor mirror for account.

## What "production" looks like

- **Hosting:** the same DigitalOcean Droplet that runs polls, at `161.35.130.140:/opt/eloquent`. Docker Compose runs `account` alongside `polls`, `complete`, `surfaces`, `caddy`, `redis`. Caddy routes `account.eloquentanalytics.com` to the `account` container on port 3000.
- **Branch:** `main` is the deploy branch. No staging branch.
- **URL:** `https://account.eloquentanalytics.com`. Custom domain via Cloudflare → Droplet A record → Caddy → `account:3000`.
- **Image:** built from the repo root `Dockerfile` into `eloquent:latest`, the same image polls uses. The container behaves as the account service because compose sets `ELOQUENT_SERVICE=account` (`docker-compose.yml` line 88).
- **Database:** DO managed Postgres. Account uses its own user/schema (`account`), wired via `ACCOUNT_DATABASE_URL` in the Droplet `.env`. The compose block maps that into the container as `DATABASE_URL`.

## Known gap before first deploy

- **Cloudflare DNS:** `dig +short account.eloquentanalytics.com` currently returns nothing. The A record `account → 161.35.130.140` has to be added in Cloudflare before the first deploy, otherwise Caddy can't get a Let's Encrypt cert and the browser flow won't resolve. Proxy mode off until the cert is issued.

## Deploy procedure

```bash
# 1. Locally: confirm main is clean and push.
git checkout main
git pull --ff-only
git status   # expect clean
git push origin main
```

No `package.json` version bump is required to deploy account — `/health` does not surface a version. Bump only if you want a paper-trail commit.

```bash
# 2. SSH to the production Droplet.
ssh root@161.35.130.140
cd /opt/eloquent

# 3. Pull the latest image. Account ships in the same image as polls.
docker compose pull account

# 4. Roll the account container. No drizzle step — see below.
docker compose up -d account

# 5. Verify.
curl -fsS https://account.eloquentanalytics.com/health
docker compose logs --tail 100 account
```

If `docker compose up -d account` fails or the container restart-loops, the previous container keeps running until the new one is healthy; roll back by reverting the image tag in `docker-compose.yml` and re-running `up -d account`.

## No drizzle migrate step

Account does not use `drizzle-kit`. Schema is created and evolved by `ensureSchema()` (`lib/account/src/schema.ts`), which runs in `service.createApp()` on boot. The first boot against an empty `account` schema creates every table; subsequent boots are idempotent. There is nothing to run by hand.

If `ensureSchema()` ever needs a destructive change (column drop, type narrowing), do that out-of-band against the DO Postgres console before the new image is pulled — the boot-time path is additive only.

## Pre-deploy gates

Run all of these locally before pushing to `main`:

- `npm run test --prefix lib/account` — 128 vitest specs across `test/` and `test/unit/`. All green.
- `npm run test:e2e --prefix lib/account` — 10 Playwright specs under `tests/e2e/`, which use the `E2E_TEST_MODE=true` dev-login bypass (not real Auth0). All green.
- `ACCOUNT_BASE_URL=http://localhost:3300 npm run oauth:smoke --prefix lib/account` — exercises the real Auth0 callback against the locally running dev server using the stored `lib/account/.auth/storage-state.json`. If you have never run `oauth:setup` on this machine, do that once first.

If any of the above fails, do not push.

## Health-check fields

`GET /health` (note: **not** `/api/health`; that path is bearer-gated on account) returns:

```json
{
  "status": "ok",
  "service": "account",
  "db": "ok",
  "timestamp": "2026-..."
}
```

Verify two things post-deploy:

- `status === "ok"` — Hono responded.
- `db === "ok"` — `SELECT 1` against `ACCOUNT_DATABASE_URL` succeeded. If this is `"error"`, the connection string or DO firewall is the most likely cause.

## Environment variables on the Droplet

All production env vars live in `/opt/eloquent/.env`. Edits:

```bash
ssh root@161.35.130.140
cd /opt/eloquent
cp .env .env.bak.$(date +%s)
vim .env
docker compose up -d account
```

The compose `account` block (lines 81–110) maps these env names. Set every one of them in the Droplet `.env`:

| `.env` key                          | Source                                                                 |
|-------------------------------------|------------------------------------------------------------------------|
| `ACCOUNT_DATABASE_URL`              | DO managed Postgres → user `account` (separate role + schema). Connection string with `sslmode=require` and the CA bundle at `/etc/ssl/do-ca.crt` (already mounted by compose for the surfaces container; account talks to Postgres directly so the URL is the source of truth). |
| `AUTH0_DOMAIN`                      | `auth.eloquentanalytics.com` (shared with polls; same tenant).         |
| `ACCOUNT_AUTH0_CLIENT_ID`           | `yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV` (account application, distinct from polls). |
| `ACCOUNT_AUTH0_CLIENT_SECRET`       | `auth0 apps show yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV --reveal-secrets --json --no-input`, or the Auth0 Dashboard. |
| `AUTH0_SECRET`                      | 32+ byte random (shared format with polls but distinct value; used to seal the account session cookie). |
| `STRIPE_SECRET_KEY`                 | Stripe Dashboard → Developers → API keys. Shared with polls.           |
| `ACCOUNT_STRIPE_WEBHOOK_SECRET`     | Stripe Dashboard → Developers → Webhooks → endpoint for `https://account.eloquentanalytics.com/api/stripe/webhook`. Distinct from the polls webhook secret. |
| `ACCOUNT_INTERNAL_IP_ALLOWLIST`     | Comma-separated CIDRs for service-to-service writes (§5.4). Empty = gated routes return 503. |
| `ACCOUNT_INTERNAL_SECRET`           | Shared HMAC secret with the calling services. Empty = gated routes return 503. |
| `X402_FACILITATOR_URL`              | x402 facilitator origin. Empty in prod = `/api/deposit` returns 503.   |
| `X402_RECEIVE_ADDRESS`              | On-chain receive address.                                              |

The compose block also pins `APP_BASE_URL`, `PUBLIC_URL`, `BASE_URL`, and `NODE_ENV=production` directly in `docker-compose.yml` — do not also set those in `.env` or the duplication will confuse future diffs.

## Cloudflare DNS

TODO before first deploy: in Cloudflare, add an A record `account → 161.35.130.140`, **proxy off** until Caddy has issued the Let's Encrypt cert. After the first successful TLS handshake you may flip the proxy on if you want CF in front. Caddyfile already has the `account.eloquentanalytics.com` block (`reverse_proxy account:3000`), so nothing changes on the Droplet.

## Auth0 callback URL

Already configured on the account Auth0 app (`yzmpfwwtTssKvJFXpJy8c1QstgHkU6FV`):

- Allowed callback: `https://account.eloquentanalytics.com/api/auth/callback` (prod) and `http://localhost:3300/api/auth/callback` (dev).
- Allowed logout: matching origins.
- `is_first_party: true`.

No Auth0 changes are needed for a routine deploy. If you ever change `APP_BASE_URL`, update the Auth0 callback list to match in the same change.

## Verification: browser-based login flow

After deploy, the canonical verification is the OAuth smoke harness pointed at prod:

```bash
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:smoke --prefix lib/account
```

This automates everything polls verifies manually — it loads `lib/account/.auth/storage-state.json` (captured once with `oauth:setup` against prod), then asserts `/app/` and `/` serve their shells without bouncing to Auth0, `/api/auth/me` returns 200 with `specialistId` + `email`, and `/api/specialists/<id>` accepts the session cookie. If you have never run `oauth:setup` against prod on this machine, do it once with `ACCOUNT_BASE_URL=https://account.eloquentanalytics.com npm run oauth:setup --prefix lib/account` and complete the Google sign-in in the headed browser.

For a quick eyeball check without storage state, open `https://account.eloquentanalytics.com` in a clean browser and confirm the redirect lands on `https://auth.eloquentanalytics.com/authorize?...`. Do not complete the Google SSO flow with real credentials in a shared session.

## Deploy checklist

- [ ] `main` clean and pushed
- [ ] 128 vitest specs green (`npm run test --prefix lib/account`)
- [ ] 10 Playwright e2e specs green (`npm run test:e2e --prefix lib/account`)
- [ ] Local `oauth:smoke` against `http://localhost:3300` green
- [ ] Cloudflare A record `account → 161.35.130.140` present (only relevant for first deploy)
- [ ] `docker compose pull account` succeeded
- [ ] `docker compose up -d account` rolled the container (no restart loop in `docker compose logs --tail 100 account`)
- [ ] `curl -fsS https://account.eloquentanalytics.com/health` returns `{"status":"ok","db":"ok",...}`
- [ ] `oauth:smoke` against `https://account.eloquentanalytics.com` green
- [ ] No new errors in `docker compose logs account`

## Common pitfalls

- **`.env` typos kill the container.** A malformed line in `/opt/eloquent/.env` leaves account in a restart loop because `service.createApp()` throws on the first missing required var (`DATABASE_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `AUTH0_*`). Always `docker compose logs --tail 100 account` immediately after `up -d`.
- **`APP_BASE_URL` drift.** It must be `https://account.eloquentanalytics.com` exactly. If the value drifts (extra slash, http instead of https, accidentally points at the polls origin), Auth0 rejects the callback with `state` mismatch and login appears to "do nothing." The value lives in `docker-compose.yml`, not `.env`, so the fix is a compose edit and `up -d account`.
- **Missing Cloudflare DNS.** Caddy waits on the ACME challenge; the container stays up but Caddy logs `no such host` and the browser sees a Cloudflare 1016. Add the A record and Caddy retries within a minute.
- **Missing or wrong `ACCOUNT_STRIPE_WEBHOOK_SECRET`.** Stripe events 400 with `No signatures found matching the expected signature` and rebill / deposit flows silently stop. The webhook secret for account is **distinct** from the polls webhook secret — do not reuse `STRIPE_WEBHOOK_SECRET`.
- **`ACCOUNT_DATABASE_URL` pointing at the polls DB.** `ensureSchema()` will create tables with the same names in the polls schema and the two services start fighting. Use a separate Postgres role + schema for account.
- **`E2E_TEST_MODE=true` in prod.** Never set this in `/opt/eloquent/.env`. It exposes `/dev-login` and `/api/auth/test-login`, which bypass Auth0. The boot logs a warning if it is set.

## Pointers

- Web gate, mount order, env contract: `lib/account/SPEC.md` §13.5.
- OAuth smoke harness, storage state, refresh cadence: `lib/account/scripts/README.md`.
- Compose block: `docker-compose.yml` lines 81–110.
- Health route source: `lib/account/src/routes/health.ts`.
- Schema bootstrap: `lib/account/src/schema.ts` (`ensureSchema()`).
