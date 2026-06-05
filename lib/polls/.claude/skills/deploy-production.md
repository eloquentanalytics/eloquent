# Skill: Deploy Eloquent Poll to Production (DigitalOcean)

Use this skill when the user asks to deploy the polls service to production, ship a release, verify a production deploy, or when changing `pre-deploy.cjs`, migrations, the Dockerfile, or production URLs.

Canonical duplicate for Cursor: `.cursor/skills/deploy-production/SKILL.md` — keep both in sync when editing workflow steps.

## What "production" looks like

- **Hosting:** DigitalOcean Droplet at `/opt/eloquent`, running Docker Compose. Caddy fronts the polls + complete containers.
- **Branch:** `main` is the deploy branch. There is no `staging` branch in the current setup.
- **URLs:** `https://polls.eloquentanalytics.com` (custom domain via Cloudflare → Droplet A record → Caddy).
- **Resource registry:** infrastructure IDs (Droplet, Neon, Auth0, Stripe) live in `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md` → *Production Resources*.

## Deploy procedure

```bash
# 1. Locally: confirm main is clean, bump version, push.
git checkout main
git pull --ff-only
# bump package.json version so /api/health reflects the new release
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "release: vX.Y.Z"
git push origin main

# 2. SSH to the production Droplet.
ssh root@<droplet-ip>
cd /opt/eloquent

# 3. Pull the latest images and apply migrations.
docker compose pull polls complete
docker compose run --rm polls npx drizzle-kit migrate

# 4. Roll the polls + complete containers.
docker compose up -d polls complete

# 5. Verify.
curl -fsS https://polls.eloquentanalytics.com/api/health
docker compose logs --tail 100 polls
```

If the migration step fails, leave the previous container running and roll back the image tag in `docker-compose.yml` before `docker compose up -d`.

## Migrations

Migrations live in `drizzle/` and run via `npx drizzle-kit migrate` against `DATABASE_URL` from `/opt/eloquent/.env`. `pre-deploy.cjs` is the legacy idempotent runner (applies migrations 0002–0006 by checking table/column existence) — keep both working until the codebase fully relies on Drizzle's own state tracking.

## Health-check fields

`GET /api/health` returns:

- `version` — from `package.json`. Bump this before every deploy so you can confirm the new image is live.
- `git_commit` — short SHA from `GIT_COMMIT` or `COMMIT_REF` if those env vars are set on the Droplet. May be `null` if not configured.

## Environment variables on the Droplet

All production env vars live in `/opt/eloquent/.env`. Editing them requires:

```bash
ssh root@<droplet-ip>
cd /opt/eloquent
vim .env                  # edit values
docker compose up -d polls  # restart with the new env
```

There is no API-driven env edit flow; the file is the source of truth. Back it up before editing (`cp .env .env.bak.$(date +%s)`).

### LiteLLM / model catalog

- `LITELLM_BASE_URL` — proxy origin **without** `/v1`. Used for `GET /api/models` → `/registry/variants`.
- `LITELLM_MASTER_KEY` — bearer token for the proxy when required.

After changing these, `docker compose up -d polls` and confirm `curl -sS "$BASE/api/models" | head -c 120` shows `variants`, not `503`.

### Auth0

Auth0 production client ID is `9g56qmXz0xjPykiK2valotP9pjpXZxPw`. Do **not** paste dev or staging Auth0 secrets into the production `.env`. Recover the secret via the Auth0 CLI (`auth0 apps show <prod-id> --reveal-secrets --json --no-input`) or the Auth0 Dashboard.

## Verification: browser-based login flow

After deploy:

1. Open `https://polls.eloquentanalytics.com` in a clean browser session.
2. Click **Sign in** — confirm the browser redirects to `https://dev-ymbupn5ncfbvxu3j.us.auth0.com/authorize?...` (Auth0 Universal Login).
3. Take a snapshot to confirm the Auth0 login page rendered (not an error page or redirect loop).
4. **Do NOT complete the Google SSO flow** (that requires real credentials). Confirming the Auth0 login page renders is sufficient to verify the redirect chain works.

## Deploy checklist

- [ ] `package.json` version bumped and pushed to `main`
- [ ] New image built and pushed to the registry (or built on the Droplet)
- [ ] `docker compose pull` ran without error
- [ ] Migrations applied (`docker compose run --rm polls npx drizzle-kit migrate`)
- [ ] `docker compose up -d polls complete` rolled the containers
- [ ] `curl -fsS https://polls.eloquentanalytics.com/api/health` returns 200 with the new `version`
- [ ] Browser login flow: navigate to prod → click Sign in → Auth0 login page renders (no redirect loop)
- [ ] No new errors in `docker compose logs polls`

## Common pitfalls

- **`.env` typos kill the container.** A malformed line in `/opt/eloquent/.env` will keep the container in a restart loop. Always check `docker compose logs polls` immediately after `up -d`.
- **APP_BASE_URL drift.** If `APP_BASE_URL` doesn't match the custom domain, Auth0 redirects break. Update `.env` and restart the container.
- **Cloudflare proxy.** Caddy provisions SSL via Let's Encrypt. The A record for `polls.eloquentanalytics.com` should be `proxied: false` until the certificate is verified.

## Pointers

- Full success criteria: `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md`
- Cursor copy: `.cursor/skills/deploy-production/SKILL.md` — keep both aligned.
- Browser verification recipes: `dev/BROWSER_TESTING.md`
