---
name: deploy-staging
description: >-
  Deploys Eloquent Poll to Render staging by fast-forwarding the staging branch,
  bumping package.json version for health verification, ensuring migrations run via
  pre-deploy, pushing GitHub, and polling /api/health until the new version appears.
  Render env changes MUST use scripts/render-merge-env.py (GET is paginated; PUT replaces all).
  Includes staging-complete criteria from dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md. Use when
  deploying or verifying staging, or when touching Render, migrations, or staging URLs.
---

# Deploy to staging (Eloquent Poll)

Claude Code copy: `.claude/skills/deploy-staging.md`. Production counterpart: `.cursor/skills/deploy-production/SKILL.md` (and `.claude/skills/deploy-production.md`). Keep Cursor ↔ Claude copies aligned when workflow steps change.

## Preconditions

- Repo root: `eloquentpoll`.
- Render **staging** service tracks the **`staging`** Git branch (`render.staging.yaml`: `branch: staging`, `preDeployCommand: node scripts/pre-deploy.cjs`).
- Staging base URL is recorded in `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` (currently `https://eloquentpoll-staging.onrender.com`). Prefer that doc if the URL changes.

## Branch model

| Branch   | Role |
|----------|------|
| `main`   | Primary integration branch; keep it green before deploy. |
| `staging`| **Only** branch Render staging deploys from. Must contain what you want live on staging. |

**Rule:** After commits land on `main`, **fast-forward `staging` to `main`** and push **both** `origin/main` and `origin/staging` so GitHub and Render stay aligned. Do not push only `main` if the goal is a staging deploy.

```bash
git checkout main && git pull origin main
# … commit work on main …
git checkout staging && git pull origin staging
git merge main --ff-only   # must succeed; resolve on main first if not
git push origin staging
git push origin main
git checkout main
```

## Migrations

- **On Render:** Every deploy runs `node scripts/pre-deploy.cjs`, which idempotently applies `drizzle/` migrations **0002–0006** (poll model, early termination, `api_keys`, `users.wallet_address`, `processed_deposits` + `siwe_nonces`).
- **Do not** assume `drizzle-kit migrate` runs in production unless the blueprint explicitly switches to it.
- **Manual apply** (e.g. before deploy or against Neon staging): from repo root, with staging `DATABASE_URL`:

```bash
DATABASE_URL="postgresql://…" node scripts/pre-deploy.cjs
```

Re-running is safe; already-applied steps log as skipped.

## Version bump (deploy fingerprint)

`GET /api/health` returns JSON including:

- `version` — read from **`package.json` field `"version"`** (semver string).
- `git_commit` — short SHA when `RENDER_GIT_COMMIT` / `GIT_COMMIT` / `COMMIT_REF` is set (Render sets this on deploy).

**Workflow:** Before pushing a staging deploy you care to verify, **increment `package.json` `"version"`** (e.g. `1.0.1` → `1.0.2`). Commit the version bump with the rest of the release (or as its own commit immediately before push). After deploy, poll until `version` in the health JSON equals the value you set.

Implementation lives in `src/lib/app-version.ts` and `src/routes/health.ts`; do not hardcode the version in `health.ts`.

## Verification before push

From repo root:

```bash
npx tsc --noEmit
```

Run targeted tests if the change touches auth, polls, billing, or migrations.

## Poll until staging shows the new version

Replace `BASE` and `WANT` below.

```bash
BASE="https://eloquentpoll-staging.onrender.com"
WANT="1.0.2"   # must match package.json "version" you just pushed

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

**Success criteria:** HTTP 200, `status` is `ok`, `db` is `ok`, and `version` equals the bumped `package.json` version. Cold starts and builds can take several minutes; 45 × 20s ≈ 15 minutes max.

Optional: confirm `git_commit` in the response matches the short SHA of the commit you pushed (Render).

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

Normative source: **`dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md`**. The tables below are copied from that document; update the skill if the doc changes.

**Rule:** Each criterion below is meant to be verified by a **human or agent using a real browser** against the staging URL where noted. **Automated test suites alone do not satisfy** these criteria—the point is real Auth0, Stripe test mode, and real LLM inference as a user would experience them.

### Stack subset (staging)

| Service | Staging requirement |
|---------|----------------------|
| **Render** | Staging service, auto-deploys from `staging` branch |
| **Neon** | Staging DB branch; app tables created |
| **Auth0** | Staging app; real social login (e.g. Google SSO) |
| **Stripe** | Test mode: webhook, test card, credit grants, meter events |
| **LLM (OpenRouter)** | Real model calls (same API/models as production intent) |

Deferred for staging (not required): Cloudflare custom domain, Resend/Mailgun, PostHog, Sentry, Axiom, BetterStack, cookie consent (see full doc).

**Infrastructure IDs** (Render service, Neon branch, Auth0 client, Stripe test objects): see **`dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md`** section *Staging Resources*.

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
| 3.5 | Credit balance updates | Dashboard balance reflects deposited amount (e.g. $10.00 net after $10 deposit with fee on total charge) |
| 3.6 | Webhook processed correctly | `checkout.session.completed` creates a Credit Grant; `GET /api/balance` reflects it |

### 4. Core product loop (poll execution)

| # | Criterion | How to verify |
|---|-----------|---------------|
| 4.1 | Poll form is functional | Dashboard "New Poll": question, options, preset, confidence threshold, max cost USD |
| 4.2 | Poll submission triggers batched multi-model inference | Run poll; result metadata shows models polled vs skipped |
| 4.3 | Tool-based voting works | Votes use `vote` tool / `choice`; failures show `toolCallFailed: true` where applicable |
| 4.4 | Early termination when conditions met | `early_terminated: true` and `termination_reason` in {`mathematical_lock`, `confidence`, `budget`, `roster_exhausted`} when applicable |
| 4.5 | FPTP tally produces a winner | `winning_option` plus model breakdown / votes |
| 4.6 | Result displays on dashboard | Card shows winner, early termination badge, model counts, skipped, cost |
| 4.7 | Result detail page works | `/result/{resultId}`: tally, early termination, thresholds, per-model votes |
| 4.8 | Cost is recorded | Dollar cost shown; Stripe Meter Event sent |
| 4.9 | Balance decrements after usage | After poll, balance lower by ~poll cost (`GET /api/balance` effective balance; invoice timing may lag) |
| 4.10 | SDK + CLI package works against staging | `cd packages/eloquentpolls && EP_API_KEY=... EP_BASE_URL=... npm run test:integration` passes |

### 5. Database

| # | Criterion | How to verify |
|---|-----------|---------------|
| 5.1 | Staging branch reachable | Neon staging endpoint accepts connections from Render |
| 5.2 | App tables exist | `users`, `ep_inputs`, `ep_results` (or equivalent) present |
| 5.3 | Data persists | After login + poll, user row and poll result retrievable from DB |

### 6. Visual verification (deployed site)

Use browser screenshots (e.g. Chrome DevTools MCP). Catches layout, assets, deploy-only breakage.

| # | Criterion | How to verify |
|---|-----------|---------------|
| 6.1 | Landing page | Screenshot: header/nav, hero (e.g. API example), presets or key sections, live feed, footer—no layout breaks |
| 6.2 | API docs | `/api/docs` screenshot; Swagger UI lists endpoints |
| 6.3 | Dashboard (authenticated) | Screenshot: poll form fields, history, balance |
| 6.4 | Result detail | `/result/{id}` screenshot: tally, early termination, breakdown, metadata |
| 6.5 | Console | No JS **errors** on landing, dashboard, result (warnings OK) |

### Definition of done: staging complete

**All six sections above must pass.** End-to-end proof flow:

1. Open staging URL → landing loads  
2. Screenshots: landing + `/api/docs`  
3. Sign in → Google SSO → Auth0 callback → dashboard with email + balance  
4. Add Funds → Stripe test checkout (~$10) → balance shows credit  
5. Run poll → batched votes + FPTP winner  
6. View Details → detail page with tally, early termination, votes  
7. Screenshots: dashboard + result page  
8. Balance decreased by approximately poll cost  

After a full pass, add a row to the **Verification Record** table in `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md`.

## Agent checklist (copy)

**Deploy mechanics**

```
- [ ] Changes committed on main; tsc clean
- [ ] package.json version incremented for this deploy
- [ ] staging fast-forward merged from main (--ff-only)
- [ ] git push origin staging && git push origin main
- [ ] Poll /api/health until version matches; status and db ok
- [ ] Any Render env edits used scripts/render-merge-env.py (or full pagination) — never single-page GET + PUT
- [ ] npm run test:e2e — all Playwright e2e tests pass against staging
- [ ] SDK/CLI integration tests pass against staging
- [ ] If schema changed: confirm new drizzle/*.sql wired in pre-deploy.cjs
```

**Staging complete (browser + screenshots)** — see criteria tables above; summary:

```
- [ ] §1 Deployment (health, deploy from staging, landing)
- [ ] §2 Authentication (Auth0 → Google → dashboard → users row)
- [ ] §3 Stripe test (pricing, checkout TEST MODE, 4242…, balance, webhook)
- [ ] §4 Poll loop (form, batching, tool votes, early exit, FPTP, UI, cost, balance)
- [ ] §5 Database (Neon reachable, tables, persistence)
- [ ] §6 Visual (screenshots landing, /api/docs, dashboard, result; no console errors)
- [ ] Walk steps 1–8 in "Definition of done"; update Verification Record in dev doc
```

## Render API: environment variables (staging)

**Staging web service ID:** `srv-d73e42dm5p6s73bi08d0` (`eloquentpoll-staging`).

### Mandatory policy — never wipe env vars

**Failure mode:** `GET /v1/services/{id}/env-vars` returns **at most 20** variables unless you paginate (`limit=100` + `cursor` from the last row). `PUT …/env-vars` **replaces the entire** environment for the service. Building a PUT payload from **one** GET response **deletes every variable not on that page** (e.g. `DATABASE_URL`, Auth0, Stripe).

**Hard rules:**

1. **Use `python3 scripts/render-merge-env.py`** for any Render env update via API on this service (or copy its pagination loop exactly). **Do not** “add one key” with a hand-rolled `curl` PUT unless you merged a **fully paginated** GET first.
2. **Do not** assume a single `curl GET` returned all keys — it did not.
3. **Sanity check:** Before PUT, the merged key count should match what the Render Dashboard shows (staging typically **~20+** keys). If your merge set is **tiny** (e.g. ≤15) while the dashboard shows many more, **stop** — truncated GET.
4. After PUT, **trigger a deploy** so new env loads.

**Docs:** [Configure environment variables](https://render.com/docs/configure-environment-variables), [List env vars](https://api-docs.render.com/reference/get-env-vars-for-service), [Update env vars](https://api-docs.render.com/reference/update-env-vars-for-service), [Render CLI](https://docs.render.com/docs/cli) (CLI v2.x does not edit env vars — API or Dashboard).

**Technical:** `PUT …/env-vars` body = JSON **array** `[{"key":"…","value":"…"}, …]`. Wrong wrappers return `400 invalid JSON`.

**Example:**

```bash
export RENDER_API_KEY=$(python3 -c "import yaml; print(yaml.safe_load(open('$HOME/.render/cli.yaml'))['api']['key'])")
python3 scripts/render-merge-env.py --service-id srv-d73e42dm5p6s73bi08d0 \
  --set LITELLM_BASE_URL=https://litellm-proxy-c6hx.onrender.com \
  --set APP_BASE_URL=https://eloquentpoll-staging.onrender.com
```

`LITELLM_MASTER_KEY` can match the `litellm-proxy` service (`srv-d6k8g59aae7s73cl3vjg`). See **deploy-production** skill for production `SERVICE_ID` and full env table.

After PUT, **trigger a deploy** (`POST /v1/services/{serviceId}/deploys` with `{}`, or Manual Deploy).

## Gotchas

- **Render env API:** `GET` is **paginated (default 20)**; **`PUT` replaces all keys**. Only **`scripts/render-merge-env.py`** (or identical cursor loop) is safe for automated merges. One-off `curl` PUT without full pagination has **wiped production/staging** before.
- **Render PUT /env-vars is destructive** if you send a partial list — always merge the **full** fetched set.
- **Uncommitted local edits:** Stash or commit before `git checkout staging` / merge.
- **Non-fast-forward:** Fix on `main` first; never force-push `staging` without team agreement.
- **Health shows old version:** Build still rolling out, wrong branch deployed, or version bump not in the pushed commit.

## Staging URL

**After deploy or verification, open staging here** (confirm in `dev/STAGING_COMPLETE_SUCCESS_CRITERIA.md` if this ever changes):

[Eloquent Poll — staging](https://eloquentpoll-staging.onrender.com)

https://eloquentpoll-staging.onrender.com
