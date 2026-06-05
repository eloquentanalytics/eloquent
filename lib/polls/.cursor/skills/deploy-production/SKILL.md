---
name: deploy-production
description: >-
  Deploys Eloquent Poll to the DigitalOcean production Droplet from main
  (polls.eloquentanalytics.com). Bumps package.json, applies migrations inside
  the polls container, rolls compose services, and verifies /api/health. Use for
  production releases, Droplet redeploys, or custom domain verification.
---

# Deploy to production (Eloquent Poll)

Canonical Claude copy: `.claude/skills/deploy-production.md` — keep both in sync.

## Environment

- **Hosting:** DigitalOcean Droplet at `/opt/eloquent`, running Docker Compose. Caddy fronts the polls + complete containers.
- **Branch:** `main` is the deploy branch.
- **URL:** `https://polls.eloquentanalytics.com` (custom domain via Cloudflare → Droplet A record → Caddy).
- **Resource registry:** Droplet ID, Neon branch, Auth0 client, Stripe webhook live in `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md` → *Production Resources*.

## Deploy procedure

```bash
# 1. Locally: bump version, push to main.
git checkout main
git pull --ff-only
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "release: vX.Y.Z"
git push origin main

# 2. SSH to the production Droplet.
ssh root@<droplet-ip>
cd /opt/eloquent

# 3. Pull, migrate, roll, verify.
docker compose pull polls complete
docker compose run --rm polls npx drizzle-kit migrate
docker compose up -d polls complete
curl -fsS https://polls.eloquentanalytics.com/api/health
docker compose logs --tail 100 polls
```

If the migration step fails, leave the previous container running and roll back the image tag in `docker-compose.yml` before `docker compose up -d`.

## Health-check fields

`GET /api/health` returns:
- `version` — from `package.json`; bump before each deploy.
- `git_commit` — short SHA from `GIT_COMMIT` / `COMMIT_REF` if set on the Droplet.

## Environment variables on the Droplet

Edit `/opt/eloquent/.env` and `docker compose up -d polls`. Back up before editing: `cp .env .env.bak.$(date +%s)`. There is no API-driven env edit flow.

### LiteLLM / model catalog
- `LITELLM_BASE_URL` — proxy origin **without** `/v1`.
- `LITELLM_MASTER_KEY` — bearer token from the proxy when required.

Confirm after restart: `curl -sS "$BASE/api/models" | head -c 120` shows `variants`, not `503`.

### Auth0
Production client ID `9g56qmXz0xjPykiK2valotP9pjpXZxPw`. Do not paste dev/staging secrets into production `.env`. Recover via `auth0 apps show <prod-id> --reveal-secrets --json --no-input` or the Auth0 Dashboard.

## Browser verification

1. Navigate to `https://polls.eloquentanalytics.com`.
2. Click **Sign in** — confirm redirect to `https://dev-ymbupn5ncfbvxu3j.us.auth0.com/authorize?...`.
3. Take snapshot — confirm Auth0 login form rendered (not a redirect loop or error).
4. **Do NOT** complete Google SSO (requires real credentials).

## Deploy checklist

- [ ] `package.json` version bumped and pushed to `main`
- [ ] `docker compose pull` ran without error
- [ ] Migrations applied (`docker compose run --rm polls npx drizzle-kit migrate`)
- [ ] `docker compose up -d polls complete` rolled the containers
- [ ] `curl -fsS https://polls.eloquentanalytics.com/api/health` returns 200 with the new `version`
- [ ] Browser login flow verified
- [ ] No new errors in `docker compose logs polls`

## Common pitfalls

- **`.env` typos kill the container** — check `docker compose logs polls` after `up -d`.
- **APP_BASE_URL drift** — must match the custom domain; restart container after editing.
- **Cloudflare proxy off for SSL** — A record `proxied: false` until Caddy provisions the cert.

## Pointers

- Full success criteria: `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md`
- Browser verification recipes: `dev/BROWSER_TESTING.md`
