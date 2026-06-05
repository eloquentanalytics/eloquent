---
name: deploy-staging
description: >-
  Placeholder skill: there is no dedicated Eloquent Poll staging environment on
  DigitalOcean yet. Documents the current status and points at deploy-production
  for releases. Update when a staging Droplet or subdomain is provisioned.
---

# Deploy to staging (Eloquent Poll)

Claude Code copy: `.claude/skills/deploy-staging.md`. Keep both in sync.

## Status (2026-06)

There is **no dedicated staging environment** on DigitalOcean yet. The previous staging service was decommissioned.

For now:

- All releases are validated locally + on the production Droplet via `.cursor/skills/deploy-production/SKILL.md`.
- `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` still describes what a staging environment should verify, and those criteria carry over once a staging subdomain is provisioned.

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
