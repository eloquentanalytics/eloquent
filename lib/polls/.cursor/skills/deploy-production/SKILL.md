---
name: deploy-production
description: >-
  Deploys Eloquent Poll to Render production from main (polls.eloquentanalytics.com),
  version bump + health verification, migrations via pre-deploy. Render env changes MUST
  use scripts/render-merge-env.py (GET is paginated; PUT replaces all). Use for production
  releases, Render production service, or custom domain verification.
---

# Deploy to production (Eloquent Poll)

Claude Code copy: `.claude/skills/deploy-production.md`. Keep both files aligned when the workflow changes.

## Preconditions

- Repo root: `eloquentpoll`.
- Render **production** tracks **`main`** (`render.yaml`: `branch: main`, `preDeployCommand: node scripts/pre-deploy.cjs`).
- **URLs:** `https://polls.eloquentanalytics.com` (custom domain), `https://eloquentpoll.onrender.com` (Render).
- **Service IDs:** Web app `srv-d73sg62dbo4c738ivfog`; LiteLLM proxy (for copying `LITELLM_MASTER_KEY`) `srv-d6k8g59aae7s73cl3vjg`.

## Branch model

Push to `main` → Render auto-deploys production. No separate production branch.

## Verification and version bump

```bash
npx tsc --noEmit
npm run test   # vitest; ignore Playwright specs if picked up incorrectly
```

Bump `package.json` `"version"`, commit, `git push origin main`.

## Poll production health

```bash
BASE="https://polls.eloquentanalytics.com"
WANT="X.Y.Z"   # package.json version you pushed
# … same loop as deploy-staging skill (grep version in JSON) …
```

Expect `status` and `db` = `ok`, `version` = `WANT`.

## Render API: environment variables (production)

**Full table, recovery steps, deploy diagnostics:** `.claude/skills/deploy-production.md`.

### Mandatory policy — never wipe env vars

**Failure mode:** `GET …/env-vars` returns **at most 20** rows by default. `PUT …/env-vars` **replaces the entire** env. One-page GET + merge + PUT **deletes** every other key. This has broken **staging and production** before.

**Hard rules:**

1. **`scripts/render-merge-env.py`** is the **default** for API env updates (paginated `limit=100` + `cursor`, full PUT). **Do not** “add one var” with raw `curl` without that loop.
2. **Never** treat a single `GET` as the full env.
3. **Sanity check:** key count should match Dashboard (~**35** on prod). Suspiciously small → **abort**.
4. **Auth0 restore:** `scripts/restore-render-production-auth0.py` (after `auth0 login`); env vars `AUTH0_PRODUCTION_CLIENT_SECRET` / `EP_PRODUCTION_AUTH0_SECRET` if CLI hangs — see `.claude/skills/deploy-production.md` § *Auth0: CLI + Render*. **Do not** use `.env.local` dev/staging Auth0 for prod app `9g56qmXz0xjPykiK2valotP9pjpXZxPw`.
5. After PUT, **trigger a deploy**.

**Docs:** [Configure env vars](https://render.com/docs/configure-environment-variables) · [List env vars](https://api-docs.render.com/reference/get-env-vars-for-service) · [Update env vars](https://api-docs.render.com/reference/update-env-vars-for-service) · [CLI](https://docs.render.com/docs/cli) (CLI does not edit env vars).

**Preferred:** `python3 scripts/render-merge-env.py --service-id srv-d73sg62dbo4c738ivfog --set KEY=VAL …` with `RENDER_API_KEY` set. `PUT` body = JSON **array** only.

**LiteLLM model catalog:** `LITELLM_BASE_URL` = proxy origin **without** `/v1`; `LITELLM_MASTER_KEY` from `litellm-proxy` (`srv-d6k8g59aae7s73cl3vjg`) on Render. After env changes, **deploy**. Confirm: `curl -sS "$BASE/api/models" | head -c 120` shows `variants`, not `503`.

**Deploy checklist:** any Render env edit → `render-merge-env.py` or full pagination — **never** single-page GET + PUT.

## Browser login flow verification (MCP)

After health confirms the new version, use Chrome DevTools MCP to verify the Auth0 login flow:

1. Navigate to `https://polls.eloquentanalytics.com`, take snapshot, confirm landing loads.
2. Click "Sign in" — browser should redirect to Auth0 Universal Login page.
3. Take snapshot — confirm Auth0 login form rendered (not a redirect loop or error).
4. **If the browser bounces between app and Auth0 without landing on a login form**, the login flow is broken. Check `src/routes/auth.ts` callback and `src/lib/auth.ts` — the most common cause is a missing `{ append: true }` on `c.header("Set-Cookie", ...)`. Hono replaces by default.
5. Navigate to `/api/auth/me` — should return 401 JSON (auth middleware functional).

**Do NOT** complete Google SSO (requires real credentials). Confirming Auth0 renders is sufficient.

## Success criteria

Source: `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md`. After deploy: health OK, landing loads, Auth0 login flow (browser MCP), `/api/docs`.

## Production URL

https://polls.eloquentanalytics.com
