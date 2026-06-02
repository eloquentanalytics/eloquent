# Deploy to staging (Eloquent Poll)

Use this skill when the user asks to deploy to staging, ship to staging, verify a staging release, or when changing Render config, `pre-deploy.cjs`, or staging URLs.

Canonical duplicate for Cursor: `.cursor/skills/deploy-staging/SKILL.md` — keep both in sync when editing workflow steps.

## Preconditions

- Repo root: `eloquentpoll`.
- Render **staging** tracks the **`staging`** Git branch (`render.staging.yaml`: `branch: staging`, `preDeployCommand: node scripts/pre-deploy.cjs`).
- Staging base URL: see `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` (currently `https://eloquentpoll-staging.onrender.com`).

## Branch model

| Branch    | Role |
|-----------|------|
| `main`    | Primary integration branch; keep it green before deploy. |
| `staging` | **Only** branch Render staging deploys from. |

After commits land on `main`, **fast-forward `staging` to `main`** and push **both** `origin/main` and `origin/staging`.

```bash
git checkout main && git pull origin main
# … commit work on main …
git checkout staging && git pull origin staging
git merge main --ff-only
git push origin staging
git push origin main
git checkout main
```

## Migrations

- **On Render:** Each deploy runs `node scripts/pre-deploy.cjs`, which idempotently applies `drizzle/` **0002–0006** (poll model, early termination, `api_keys`, `users.wallet_address`, `processed_deposits`, `siwe_nonces`).
- **Manual:** `DATABASE_URL="postgresql://…" node scripts/pre-deploy.cjs` from repo root. Safe to re-run.

## Version bump (health fingerprint)

- Bump **`package.json` `"version"`** before a deploy you need to verify.
- `GET /api/health` returns `version` (from package.json) and `git_commit` (short SHA on Render via `RENDER_GIT_COMMIT`).
- Implementation: `src/lib/app-version.ts`, `src/routes/health.ts`.

## Verification before push

```bash
npx tsc --noEmit
```

## Poll until staging shows the new version

```bash
BASE="https://eloquentpoll-staging.onrender.com"
WANT="1.0.2"   # must match package.json "version" you pushed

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

Success: `status` and `db` are `ok`, `version` matches bumped semver.

## E2E smoke tests (automated)

After the health poll confirms the new version is live, run the Playwright e2e suite against staging:

```bash
npm run test:e2e
```

This exercises the three deposit/payment surfaces (Stripe checkout form + auth gate, x402 402-response shape, free trial surface registration) plus the models catalog (`tests/e2e/models-catalog-staging.spec.ts`: `GET /api/models`, `/models` in Chromium) against `https://eloquentpoll-staging.onrender.com`. All tests must pass before proceeding to browser verification.

If the full Stripe card flow test skips (requires `E2E_TEST_MODE=true` on Render), the remaining tests still confirm the surfaces are live and correctly configured.

The models catalog tests (`model_variant_seo_surface`: `GET /api/models`, SSR `/models`) **skip** while `GET /api/models` returns 404 (feature not yet on that host). After deploy, re-run `npm run test:e2e` — they should **run and pass** if `LITELLM_BASE_URL` is set on Render and the proxy serves `/registry/variants`.

## SDK/CLI package tests against staging

After e2e smoke tests pass, run the `eloquentpolls` package integration tests against staging to verify the published SDK and CLI work against the deployed API:

```bash
cd packages/eloquentpolls
EP_API_KEY=ep_k_xxx EP_BASE_URL=https://eloquentpoll-staging.onrender.com npm run test:integration
cd ../..
```

These tests exercise `EloquentPoll.poll()`, `getResult()`, `getBalance()`, and the CLI binary (`node dist/cli.js`) against the live staging API. They are gated by `EP_API_KEY` — if no key is set, the suite skips gracefully.

## Staging complete: success criteria

**Source of truth:** `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` — keep this section aligned when that file changes.

Verify with a **real browser** where applicable; **automated tests alone are not enough** for these criteria.

### Stack subset (staging)

| Service | Staging requirement |
|---------|----------------------|
| **Render** | Staging service, auto-deploys from `staging` branch |
| **Neon** | Staging DB branch; app tables created |
| **Auth0** | Staging app; real social login (e.g. Google SSO) |
| **Stripe** | Test mode: webhook, test card, credit grants, meter events |
| **LLM (OpenRouter)** | Real model calls |

Deferred (not required on staging): Cloudflare vanity domain, email, PostHog, Sentry, Axiom, BetterStack, cookie consent — see full doc.

**Resource IDs** (Render, Neon, Auth0, Stripe test): `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` → *Staging Resources*.

### 1. Deployment

| # | Criterion | How to verify |
|---|-----------|---------------|
| 1.1 | Staging service exists on Render and is healthy | `GET https://{staging-url}/api/health` returns 200 |
| 1.2 | Service auto-deploys from the `staging` branch | Push a commit to `staging`; confirm Render picks it up and deploys |
| 1.3 | Landing page loads without errors | Navigate to staging URL; page renders with sign-in button visible |

### 2. Authentication

| # | Criterion | How to verify |
|---|-----------|---------------|
| 2.1 | Auth0 login redirects correctly | Click "Sign in"; browser redirects to Auth0 Universal Login |
| 2.2 | Google SSO completes | Select Google account; Auth0 handles OAuth and redirects back to the app |
| 2.3 | Callback succeeds without error | `/api/auth/callback` processes the code and lands the user on the dashboard (no 500, no error page) |
| 2.4 | Dashboard shows authenticated state | Dashboard displays the user's email address and a sign-out link |
| 2.5 | User record created in database | The `users` table in the staging Neon branch contains a row with the correct `auth0_user_id` and `email` |

### 3. Payments (Stripe test mode)

| # | Criterion | How to verify |
|---|-----------|---------------|
| 3.1 | Add Funds page loads | Navigate to `/pricing`; form shows credit amount input, service fee breakdown, and total |
| 3.2 | Stripe Checkout opens in test mode | Click "Add Funds"; browser redirects to `checkout.stripe.com` with "TEST MODE" badge visible |
| 3.3 | Test card payment succeeds | Card `4242 4242 4242 4242`, any future expiry, any CVC, name, ZIP; Pay completes |
| 3.4 | Redirect back to app with success message | Browser returns to `/pricing?success=true` with confirmation |
| 3.5 | Credit balance updates | Dashboard balance reflects deposited amount |
| 3.6 | Webhook processed correctly | `checkout.session.completed` → Credit Grant; `GET /api/balance` reflects it |

### 4. Core product loop (poll execution)

| # | Criterion | How to verify |
|---|-----------|---------------|
| 4.1 | Poll form is functional | Dashboard "New Poll": question, options, preset, confidence, max cost USD |
| 4.2 | Batched multi-model inference | Run poll; metadata shows models polled vs skipped |
| 4.3 | Tool-based voting | `vote` / `choice`; failures as `toolCallFailed` where applicable |
| 4.4 | Early termination | `early_terminated`, `termination_reason` when applicable |
| 4.5 | FPTP winner | `winning_option` + model breakdown |
| 4.6 | Dashboard result card | Winner, early termination badge, counts, skipped, cost |
| 4.7 | Result detail | `/result/{id}`: tally, thresholds, per-model votes |
| 4.8 | Cost recorded | Shown in UI; Stripe Meter Event |
| 4.9 | Balance after poll | Lower by ~cost (`GET /api/balance`; invoice timing may lag) |
| 4.10 | SDK + CLI package works against staging | `cd packages/eloquentpolls && EP_API_KEY=... EP_BASE_URL=... npm run test:integration` passes |

### 5. Database

| # | Criterion | How to verify |
|---|-----------|---------------|
| 5.1 | Staging branch reachable | Neon accepts connections from Render |
| 5.2 | App tables exist | `users`, `ep_inputs`, `ep_results` (or equivalent) |
| 5.3 | Data persists | User row + poll result retrievable after flow |

### 6. Visual verification

Screenshots (e.g. Chrome DevTools MCP); review before marking complete.

| # | Criterion | How to verify |
|---|-----------|---------------|
| 6.1 | Landing | Header/nav, hero, key sections, live feed, footer — no layout breaks |
| 6.2 | `/api/docs` | Swagger UI lists endpoints |
| 6.3 | Dashboard (logged in) | Poll form, history, balance |
| 6.4 | `/result/{id}` | Tally, early termination, breakdown, metadata |
| 6.5 | Console | No JS errors on landing, dashboard, result |

### Definition of done

All **six** sections pass. Walk: (1) staging URL → landing (2) screenshots landing + docs (3) sign in → SSO → dashboard (4) Add Funds → test checkout → balance (5) run poll → winner (6) View Details (7) screenshots dashboard + result (8) balance down ~poll cost.

Update **Verification Record** in `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` after a full pass.

## Checklist

**Deploy**

- [ ] `main` clean; `npx tsc --noEmit`
- [ ] `package.json` version bumped
- [ ] `staging` fast-forward from `main`; push both branches
- [ ] Poll `/api/health` until `version` matches
- [ ] Any Render env change used `scripts/render-merge-env.py` (or full pagination) — **never** single-page GET + PUT
- [ ] `npm run test:e2e` — all Playwright e2e tests pass against staging
- [ ] SDK/CLI integration tests pass against staging
- [ ] New `drizzle/*.sql` in `pre-deploy.cjs` if schema changed

**Staging complete** — all §1–§6 criteria above; steps 1–8; Verification Record updated

## Setting Render env vars safely

**Staging web service ID:** `srv-d73e42dm5p6s73bi08d0` (`eloquentpoll-staging`).

### Mandatory policy — never wipe env vars

**Failure mode:** Render’s `GET …/env-vars` returns **at most 20** rows by default. `PUT …/env-vars` **replaces the entire** environment. A merge built from **one** GET response **permanently deletes** every other key (`DATABASE_URL`, Auth0, Stripe, etc.). This has broken **staging and production** in the past.

**Hard rules:**

1. **`python3 scripts/render-merge-env.py`** is the **default** for any API-based env change (paginated `limit=100` + `cursor`, then full PUT). **Do not** hand-roll `curl` PUT to “add a variable” without the same pagination loop.
2. **Never** trust a single `curl GET` as the full env.
3. **Sanity check:** merged key count should match the Render Dashboard (staging usually **~20+**). If your set is suspiciously small, **abort** — truncated GET.
4. **Auth0 on production:** `scripts/restore-render-production-auth0.py` (uses the merge script internally). Staging Auth0: merge via `render-merge-env.py` with secrets from Auth0 Dashboard / CLI for the **staging** app only.
5. After PUT, **deploy** the service so workers reload env.

**References:** [Configure environment variables](https://render.com/docs/configure-environment-variables), [List env vars](https://api-docs.render.com/reference/get-env-vars-for-service), [Update env vars](https://api-docs.render.com/reference/update-env-vars-for-service), [Render CLI](https://docs.render.com/docs/cli) (no env edits in CLI v2.x — API or Dashboard).

**PUT body:** JSON array `[{"key":"…","value":"…"}, …]` only.

**Example:**

```bash
export RENDER_API_KEY=$(python3 -c "import yaml; print(yaml.safe_load(open('$HOME/.render/cli.yaml'))['api']['key'])")
python3 scripts/render-merge-env.py --service-id srv-d73e42dm5p6s73bi08d0 \
  --set LITELLM_BASE_URL=https://litellm-proxy-c6hx.onrender.com \
  --set APP_BASE_URL=https://eloquentpoll-staging.onrender.com
# add --set LITELLM_MASTER_KEY='…' when the proxy requires it
```

Blueprint keys for LiteLLM live in `render.staging.yaml` / `render.yaml` (`sync: false`); values are set in the Dashboard or via the script above. After a successful PUT, **start a new deploy** (`POST /v1/services/${SERVICE_ID}/deploys` with `{}`, or Manual Deploy).

If vars are accidentally wiped, recover from:
- `neonctl connection-string` for DATABASE_URL
- `auth0 apps show <client_id> --reveal-secrets` for Auth0 secrets
- `.env.local` comments for Stripe live keys, R2 keys
- Generate new `AUTH0_SECRET` and `CRON_SECRET` with `openssl rand -hex 32` (invalidates user sessions)

## Gotchas

- **Render env API:** `GET` is **paginated (default 20)**; **`PUT` replaces all**. Partial merges have **wiped** staging/production. Only **`scripts/render-merge-env.py`** (or an identical cursor loop) is safe for API updates.
- **Render PUT /env-vars** replaces the full env — see section above.
- Stash/commit before switching branches if you have dirty trees.
- If `--ff-only` fails, fix divergence on `main` first.
- Old `version` on health: deploy still building or version bump not in pushed commit.

## Staging URL

**Last step — open staging** (verify in `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` if the host changes):

[Eloquent Poll — staging](https://eloquentpoll-staging.onrender.com)

https://eloquentpoll-staging.onrender.com
