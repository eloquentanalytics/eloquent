# Skill: Deploy Eloquent Poll to Staging

Use this skill when the user asks to deploy to staging, ship to staging, or verify a staging release.

Canonical duplicate for Cursor: `.cursor/skills/deploy-staging/SKILL.md` — keep both in sync when editing workflow steps.

## Status (2026-06)

There is **no dedicated staging environment** on DigitalOcean yet. The previous staging service was decommissioned.

For now:

- All releases are validated locally + on the production Droplet via the deploy-production skill.
- `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` still describes what a staging environment should verify, and the criteria there carry over once a staging subdomain is provisioned.

## When a staging environment exists

If a staging Droplet (or staging subdomain on the production Droplet) is added later, the deploy procedure mirrors production:

```bash
ssh root@<staging-droplet-ip>
cd /opt/eloquent
docker compose pull polls complete
docker compose run --rm polls npx drizzle-kit migrate
docker compose up -d polls complete
curl -fsS https://<staging-host>/api/health
```

Update this skill, `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` → *Staging Resources*, and `playwright.config.ts` with the actual staging hostname when the environment is live.

## Until then

Run validations against production with caution (read-only checks, no test webhooks, no destructive actions). Use:

- `tests/e2e/*.spec.ts` with `BASE_URL=https://polls.eloquentanalytics.com npm run test:e2e` for surface-level checks.
- `dev/BROWSER_TESTING.md` for browser-based verification recipes.
