# Deploy to production (Eloquent Poll)

Use this skill when the user asks to deploy to production, ship to prod, release, or go live.

Canonical duplicate for Cursor: `.cursor/skills/deploy-production/SKILL.md` — keep both in sync when editing workflow steps.

## Preconditions

- Repo root: `eloquentpoll`.
- Render **production** tracks the **`main`** Git branch (`render.yaml`: `branch: main`, `preDeployCommand: node scripts/pre-deploy.cjs`).
- Production URL: `https://polls.eloquentanalytics.com`
- Render URL: `https://eloquentpoll.onrender.com`

## Production resources

| Resource | Identifier |
|----------|------------|
| Render service (eloquentpoll) | `srv-d73sg62dbo4c738ivfog` |
| Render dashboard | `https://dashboard.render.com/web/srv-d73sg62dbo4c738ivfog` |
| LiteLLM proxy (same workspace) | `srv-d6k8g59aae7s73cl3vjg` — source for `LITELLM_MASTER_KEY` when syncing app services |
| Neon project | `plain-darkness-63242343` |
| Neon branch | `br-proud-mode-amopgc5l` (production) |
| Auth0 app | client_id `9g56qmXz0xjPykiK2valotP9pjpXZxPw` |
| Auth0 tenant | `dev-ymbupn5ncfbvxu3j.us.auth0.com` |
| Stripe webhook | `we_1TFvrOF3rZgZ4Ssj7gto4rY0` (live mode) |
| Cloudflare zone | `c908fb3e1faf7b4396e783646a17f3ec` |
| DNS | `polls.eloquentanalytics.com` CNAME `eloquentpoll.onrender.com` |
| Render API key | `~/.render/cli.yaml` → `api.key` |

## Branch model

Production deploys directly from `main`. No merge required — just push to `main`.

```
feature branch → main (PR or direct) → Render auto-deploys production
```

## Step 1: Verification before push

```bash
npx tsc --noEmit       # must be clean
npm run test           # vitest unit/integration tests pass
```

The 3 Playwright `.spec.ts` "failures" in vitest are expected (vitest picks up Playwright files incorrectly). Ignore them — only actual test failures matter.

## Step 2: Version bump

Bump `package.json` `"version"` (semver patch for fixes, minor for features).

```bash
# Example: 1.0.6 → 1.0.7
```

`GET /api/health` returns `version` + `git_commit` — used to confirm the new deploy is live.

## Step 3: Commit and push

```bash
git add <changed-files>
git commit -m "feat/fix: description

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
git push origin main
```

This triggers the Render auto-deploy pipeline: build → pre-deploy migration (`node scripts/pre-deploy.cjs`) → start.

## Step 4: Poll until production shows the new version

```bash
BASE="https://polls.eloquentanalytics.com"
WANT="1.0.7"   # must match package.json "version" you pushed

i=0
while [ "$i" -lt 45 ]; do
  body=$(curl -fsS --max-time 30 "$BASE/api/health" 2>/dev/null) || body=""
  if echo "$body" | grep -q "\"version\"[[:space:]]*:[[:space:]]*\"$WANT\""; then
    echo "$body"
    echo "OK: health.version == $WANT"
    exit 0
  fi
  echo "attempt $i: $(echo "$body" | head -c 200)"
  i=$((i + 1))
  sleep 20
done
echo "FAIL: version $WANT not seen after polling"
exit 1
```

Typical deploy time: 2–4 minutes (build ~15s, pre-deploy ~5s, cold start ~30s). If the poll runs past attempt 10 with empty responses, the deploy likely failed — check logs.

## Step 5: Verify health

Confirm the response includes:
- `"status":"ok"` — app is running
- `"db":"ok"` — database connected
- `"version":"X.Y.Z"` — matches the bumped version

## Diagnosing failed deploys

```bash
# Check deploy status
RENDER_API_KEY=$(python3 -c "import yaml; print(yaml.safe_load(open('$HOME/.render/cli.yaml'))['api']['key'])")
SERVICE_ID="srv-d73sg62dbo4c738ivfog"

curl -s "https://api.render.com/v1/services/${SERVICE_ID}/deploys?limit=3" \
  -H "Authorization: Bearer ${RENDER_API_KEY}" | python3 -c "
import json, sys
for d in json.load(sys.stdin):
  dep = d['deploy']
  print(f'{dep[\"id\"]}  {dep[\"status\"]}  {dep[\"commit\"][\"id\"][:7]}  {dep[\"commit\"][\"message\"][:60]}')"
```

```bash
# Check build/app logs around deploy time
render logs -o text -r srv-d73sg62dbo4c738ivfog --limit 50 --type build
render logs -o text -r srv-d73sg62dbo4c738ivfog --limit 50 --type app --start "2026-04-03T19:00:00Z"
```

Common failure modes:
- **`pre_deploy_failed`**: Usually a migration error. Check if `DATABASE_URL` is set and if new migration SQL is valid.
- **Build fails with TS7016 (missing type declarations)**: `NODE_ENV=production` caused `npm ci` to skip devDependencies. The build command must prefix with `NODE_ENV=development`.
- **502 on first request after deploy**: Cold start. Wait 30–60s and retry.

## Migrations

- **On Render:** Pre-deploy runs `node scripts/pre-deploy.cjs`, which idempotently applies migrations 0002–0006 by checking table/column existence before each migration.
- **Generating new migrations:** `npx drizzle-kit generate` after schema changes in `src/db/schema.ts`. Commit both the `.sql` file and `drizzle/meta/` journal. Then add an idempotent guard for the new migration in `scripts/pre-deploy.cjs`.
- **Both staging and production** use the same `pre-deploy.cjs` script.

## Setting Render env vars safely

**Production web service ID:** `srv-d73sg62dbo4c738ivfog` (`eloquentpoll`).

### Mandatory policy — never wipe env vars

**Failure mode:** Render’s `GET …/env-vars` returns **at most 20** rows by default. `PUT …/env-vars` **replaces the entire** environment. A merge built from **one** GET response **permanently deletes** every other key (`DATABASE_URL`, Auth0, Stripe, etc.). This has broken **staging and production** in the past.

**Hard rules:**

1. **`python3 scripts/render-merge-env.py`** is the **default** for any API-based env change (paginated `limit=100` + `cursor`, then full PUT). **Do not** hand-roll `curl` PUT to “add a variable” without the same pagination loop.
2. **Never** trust a single `curl GET` as the full env.
3. **Sanity check:** merged key count should match the Render Dashboard (production typically **~35** keys — see table below). If your set is suspiciously small, **abort** — truncated GET.
4. **Auth0 on production:** `scripts/restore-render-production-auth0.py` (uses the merge script internally). **Do not** use `.env.local` dev/staging Auth0 credentials for prod client id `9g56qmXz0xjPykiK2valotP9pjpXZxPw`.
5. After PUT, **deploy** the service so workers reload env.

**References:** [Environment variables (dashboard)](https://render.com/docs/configure-environment-variables), [List env vars (REST)](https://api-docs.render.com/reference/get-env-vars-for-service), [Update env vars (REST)](https://api-docs.render.com/reference/update-env-vars-for-service), [Render CLI](https://docs.render.com/docs/cli) (deploys/logs; **CLI v2.x does not edit env vars** — use the API or Dashboard).

**PUT replaces everything:** `PUT …/env-vars` sets the **entire** env. Body must be a JSON **array** `[{"key":"…","value":"…"}, …]`. Shapes like `{"envVars":[…]}` return **`400 invalid JSON`**.

### Preferred: repo merge script (paginated GET + full PUT)

From repo root (requires `RENDER_API_KEY` — e.g. `export RENDER_API_KEY=$(python3 -c "import yaml; print(yaml.safe_load(open('$HOME/.render/cli.yaml'))['api']['key'])")`):

```bash
python3 scripts/render-merge-env.py --service-id srv-d73sg62dbo4c738ivfog \
  --set LITELLM_BASE_URL=https://litellm-proxy-c6hx.onrender.com \
  --set LITELLM_MASTER_KEY='(copy from litellm-proxy service env on Render)'
```

### Inline Python (only if you cannot run the script)

Implement the same **cursor loop** as `scripts/render-merge-env.py` (`limit=100`, then `?cursor=` from the last item) before building the PUT array.

After changing env vars, **you must start a new deploy** — Render's env var API does **NOT** auto-trigger a redeploy. Use Dashboard **Manual Deploy**, or `POST https://api.render.com/v1/services/{serviceId}/deploys` with `{}` body and `Authorization: Bearer …`. If a code push and env var change happen close together, the code-triggered deploy may finish before the env var PUT, leaving the running instance without the new var. Always verify via the provision/health endpoint after deploy. Confirm model catalog: `curl -sS "$BASE/api/models" | head -c 200` should show JSON with `variants`, not `503` + `LITELLM_BASE_URL`.

### Full production env var list (~35 vars)

| Variable | Source | Notes |
|----------|--------|-------|
| `DATABASE_URL` | `neonctl connection-string --project-id plain-darkness-63242343 --branch br-proud-mode-amopgc5l` | Neon production branch |
| `AUTH0_SECRET` | `openssl rand -hex 32` | Random; changing it invalidates all sessions |
| `AUTH0_DOMAIN` | `auth.eloquentanalytics.com` | Custom domain (raw: `dev-ymbupn5ncfbvxu3j.us.auth0.com`) |
| `AUTH0_ISSUER_BASE_URL` | `https://auth.eloquentanalytics.com` | Custom domain |
| `AUTH0_CLIENT_ID` | `9g56qmXz0xjPykiK2valotP9pjpXZxPw` | Production Auth0 app |
| `AUTH0_CLIENT_SECRET` | `auth0 apps show 9g56qmXz0xjPykiK2valotP9pjpXZxPw --reveal-secrets` | |
| `APP_BASE_URL` | `https://polls.eloquentanalytics.com` | Custom domain |
| `DIALAI_LLM_BASE_URL` | `https://litellm-proxy-c6hx.onrender.com/v1` | LiteLLM OpenAI-compatible base (`/v1`) |
| `LITELLM_BASE_URL` | `https://litellm-proxy-c6hx.onrender.com` | **No `/v1`** — origin only; used for `GET /api/models` → `/registry/variants` |
| `LITELLM_MASTER_KEY` | Render service `litellm-proxy` (`srv-d6k8g59aae7s73cl3vjg`) env `LITELLM_MASTER_KEY` | Bearer token for proxy when required |
| `OPENROUTER_API_TOKEN` | `.env.local` → `OPENROUTER_API_TOKEN` | Same across envs |
| `STRIPE_SECRET_KEY` | `.env.local` → commented `sk_live_...` block | Live mode |
| `STRIPE_WEBHOOK_SECRET` | `.env.local` → commented `whsec_...` block | Live webhook |
| `STRIPE_METER_ID` | `.env.local` → commented `mtr_...` block | Live meter |
| `STRIPE_PRICE_ID` | `.env.local` → commented `price_...` block | Live price |
| `SERVICE_FEE_RATE` | `0.10` | 10% service fee |
| `R2_ACCOUNT_ID` | `.env.local` | Same across envs |
| `R2_ACCESS_KEY_ID` | `.env.local` | Same across envs |
| `R2_SECRET_ACCESS_KEY` | `.env.local` | Same across envs |
| `R2_BUCKET_NAME` | `eloquent-files` | Same across envs |
| `CRON_SECRET` | `openssl rand -hex 32` | Random; used for `/api/internal/*` auth |
| `NODE_ENV` | `production` | Fixed |
| `X402_FACILITATOR_URL` | `https://api.cdp.coinbase.com/platform/v2/x402` | CDP production facilitator |
| `X402_NETWORK` | `base` | Base mainnet |
| `X402_PAY_TO_ADDRESS` | `dev/production-wallet.txt` → Address | USDC receive wallet |
| `CDP_API_KEY_ID` | `.env.local` → `CDP_API_KEY_ID` | CDP API key |
| `CDP_API_KEY_SECRET` | `.env.local` → `CDP_API_KEY_SECRET` | CDP API secret (base64 Ed25519) |
| `SIWE_DOMAIN` | `polls.eloquentanalytics.com` | Sign-In with Ethereum domain |
| `ADMIN_SECRET` | `openssl rand -base64 32` | Bearer token for `/api/internal/provision` and `/api/internal/topup` |

### Recovery if vars are wiped

1. **DATABASE_URL:** `neonctl connection-string --project-id plain-darkness-63242343 --branch br-proud-mode-amopgc5l`
2. **AUTH0_CLIENT_SECRET:** `auth0 apps show 9g56qmXz0xjPykiK2valotP9pjpXZxPw --reveal-secrets --json` (or Auth0 Dashboard → Applications → the prod app → **Credentials**)
3. **AUTH0_DOMAIN / AUTH0_ISSUER_BASE_URL / AUTH0_CLIENT_ID:** see env var table above (public IDs/URLs)
4. **AUTH0_SECRET / CRON_SECRET:** reuse previous value from a secure backup if possible; else `openssl rand -hex 32` (new value **invalidates all sessions**)
5. **Stripe live keys, R2 keys, CDP keys:** `.env.local` commented blocks
6. **X402_PAY_TO_ADDRESS:** `dev/production-wallet.txt`

After restoring values, merge with **`scripts/render-merge-env.py`** (one `--set` per key), then trigger a **Manual Deploy**.

### Auth0: CLI + Render (production app)

Production application client id: **`9g56qmXz0xjPykiK2valotP9pjpXZxPw`** (same tenant `dev-ymbupn5ncfbvxu3j.us.auth0.com`).

**Automated restore (run on your machine after `auth0 login`):**

```bash
python3 scripts/restore-render-production-auth0.py
```

The script calls `auth0 apps show <prod-id> --reveal-secrets --json --no-input`, then paginated Render merge + PUT. If the CLI **hangs** (headless / token refresh), set the client secret from the Auth0 Dashboard instead:

```bash
export AUTH0_PRODUCTION_CLIENT_SECRET='…'   # prod app → Credentials
export EP_PRODUCTION_AUTH0_SECRET='…'       # optional; previous Render AUTH0_SECRET to avoid logging everyone out
python3 scripts/restore-render-production-auth0.py
```

**`.env.local` caveat:** active `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` there are for **local dev** (different application). Commented “Staging” lines are for staging only. **Do not** paste dev or staging secrets into Render for the production client id above.

## Step 6: Browser login flow verification (MCP)

After health confirms the new version is live, use the Chrome DevTools MCP to verify the full Auth0 login flow works end-to-end. This catches Set-Cookie regressions, callback redirect loops, and session persistence bugs that API-only tests cannot detect.

**Procedure:**

1. **Navigate to production** — open `https://polls.eloquentanalytics.com` in the MCP browser.
2. **Take a snapshot** — confirm the landing page loads (header, sign-in button visible).
3. **Click "Sign in"** — the browser should redirect to `https://dev-ymbupn5ncfbvxu3j.us.auth0.com/authorize?...` (Auth0 Universal Login). Take a snapshot to confirm the Auth0 login page rendered (not an error page or redirect loop).
4. **Check for redirect loops** — if the browser bounces between the app and Auth0 more than once without landing on a login form, the login flow is broken. **Stop the deploy and investigate `src/routes/auth.ts` callback handler and `src/lib/auth.ts` Set-Cookie calls** — the most common cause is a missing `{ append: true }` on `c.header("Set-Cookie", ...)`.
5. **Do NOT complete the Google SSO flow** (that requires real credentials). Confirming the Auth0 login page renders is sufficient to verify the redirect chain works.
6. **Verify `/api/auth/me` returns 401** (not authenticated) — confirms the auth middleware is functional, not erroring.

**What this catches:**
- Hono `c.header("Set-Cookie", ...)` regressions where session cookies get overwritten (the exact bug that caused infinite redirects in v1.0.49)
- Auth0 callback URL misconfiguration
- Broken OAuth state cookie flow
- HTTPS/Secure cookie issues on the custom domain

```
# Quick verification sequence (MCP tools):
# 1. navigate_page → https://polls.eloquentanalytics.com
# 2. take_snapshot → confirm landing page
# 3. click "Sign in" link/button
# 4. take_snapshot → confirm Auth0 login page (not redirect loop)
# 5. check console messages for errors
# 6. navigate to /api/auth/me → confirm 401 JSON response
```

## Step 7: Production smoke test (automated)

After health confirms the new version, run the full lifecycle smoke test. This tests login, generate-with-AI, poll submission, and result completion end-to-end on production.

**Script:** `scripts/production-smoke.ts`

Uses your installed Chrome (`channel: "chrome"`) with a persistent profile that saves your Google OAuth session. First run is headed (you sign in once); subsequent runs are fully headless.

### One-time setup

```bash
npx tsx scripts/production-smoke.ts
```

A Chrome window opens → Auth0 login → click "Continue with Google" → pick your account. Once you land on the dashboard, the test runs automatically and saves the session to `tests/e2e/.auth/chrome-profile/`.

### Subsequent runs (headless)

```bash
npx tsx scripts/production-smoke.ts
```

### What it tests

1. **Auth**: navigates to `/dashboard`, confirms session or completes OAuth
2. **Generate with AI**: enters a timestamped question, clicks "Generate with AI", verifies 2+ options returned
3. **Poll submission**: uses "Fast & cheap" preset, submits poll, verifies redirect to `/result/EP-*`
4. **Results**: polls API until poll completes (up to 120s), reports winner, tally, model count, cost, runtime

### Options

| Env var | Effect |
|---------|--------|
| `HEADED=1` | Force headed mode (watch the browser) |
| `BASE_URL=https://...` | Override target URL |

### Session expired?

```bash
rm -rf tests/e2e/.auth/chrome-profile
npx tsx scripts/production-smoke.ts   # re-opens Chrome for sign-in
```

### Example output

```
[smoke] PASS — EP-2026-05-03-6vhF_1
  Question: Smoke test 1777818643097: Which season has the best weather?
  Options:  Spring | Summer | Autumn | Winter
  Winner:   Spring
  Tally:    {"Autumn":0,"Spring":1,"Summer":0,"Winter":0}
  Models:   1 succeeded, 1 failed
  Cost:     $0.0006
  Runtime:  5.9s
```

## Production success criteria

**Source of truth:** `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md`

Quick smoke test after deploy:

1. `GET /api/health` returns `{"status":"ok","db":"ok","version":"X.Y.Z"}`
2. Landing page loads at `https://polls.eloquentanalytics.com`
3. Auth0 login redirects and returns correctly
4. `/api/docs` shows Swagger UI
5. `npx tsx scripts/production-smoke.ts` passes (full lifecycle)

Full verification (when doing a major release): walk all 7 sections in `dev/PRODUCTION_COMPLETE_SUCCESS_CRITERIA.md`.

## Checklist

**Deploy**

- [ ] `npx tsc --noEmit` — clean
- [ ] `npm run test` — all tests pass
- [ ] `package.json` version bumped
- [ ] Changes committed and pushed to `main`
- [ ] Poll `/api/health` until `version` matches
- [ ] New `drizzle/*.sql` committed if schema changed
- [ ] Any Render env change used `scripts/render-merge-env.py` (or full pagination) — **never** single-page GET + PUT

**After deploy**

- [ ] Health endpoint returns `ok` for both `status` and `db`
- [ ] Landing page loads on custom domain
- [ ] Browser login flow: MCP → navigate to prod → click Sign in → Auth0 login page renders (no redirect loop)
- [ ] `/api/auth/me` returns 401 (auth middleware functional)
- [ ] `npx tsx scripts/production-smoke.ts` passes (login → generate → poll → results)
- [ ] No new console errors

## Gotchas

- **Render env API:** `GET` is **paginated (default 20)**; **`PUT` replaces all**. Partial merges have **wiped** staging/production. Only **`scripts/render-merge-env.py`** (or an identical cursor loop) is safe for API updates.
- **Render PUT /env-vars** — the PUT body must list **every** key to retain.
- Old `version` on health: deploy still building, or version bump wasn't in the pushed commit.
- Pre-deploy uses `node scripts/pre-deploy.cjs` (reads `DATABASE_URL` from env). If `DATABASE_URL` is missing, pre-deploy fails.
- Changing `AUTH0_SECRET` invalidates all user sessions — users must re-login.
- First request after deploy may 502 (cold start) — wait 30–60s.
- **Env var PUT does NOT redeploy.** If you push code and set env vars at the same time, the code-triggered deploy may finish before the PUT completes. The running instance will NOT have the new env var. Always trigger a manual deploy after env var changes, then verify.
- Both staging and production use the same `pre-deploy.cjs` idempotent migration script.

## Production URL

**Last step — open production:**

[Eloquent Poll — production](https://polls.eloquentanalytics.com)

https://polls.eloquentanalytics.com
