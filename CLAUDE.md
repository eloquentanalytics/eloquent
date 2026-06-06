# CLAUDE.md

## Project context

Read `README.md` before working in this repo.

## Local issue tracker

Taskwarrior is available on this machine for lightweight agent-visible issues. Data is stored in `~/.task`.

### Common commands

```bash
task list                          # all pending
task list project:eloquent         # project filter
task list project:eloquent +experiment
task 24 info                       # full detail + annotations
task 24 done                       # mark complete
echo yes | task 24 delete          # delete (non-interactive)
task help add                      # help — NOT task add --help
```

`task add --help` creates a task literally named `--help`. Use `task help add` instead.

### Creating tasks

Use a **short description** and put long detail in **annotations**:

```bash
task add project:eloquent +experiment description:"exp A1: screenshot comprehension" \
  depends:23

task annotate "H: explicit labels ↑ accuracy. Variants: dense vs simplified. N≥50 via complete."
```

Modifications on `task add` (before the description):

- `project:eloquent`
- `+tag` — only for tags **without hyphens** (see below)
- `depends:23` — numeric id or UUID
- `priority:H`
- `description:"..."` — **always set explicitly**; keep it one line

### Tags (important)

| Intent | Command |
|--------|---------|
| Add simple tag | `task 24 modify +experiment` or `task 24 mod +experiment` |
| Set tags incl. hyphens | `task 24 modify tags:experiment,agent-readable,human-steering` |
| At create time | `task add +experiment ...` (no hyphens) |

**Never** `task ID modify +agent-readable` — Taskwarrior treats `+word-word` as a **description change**, not a tag, and **overwrites the description**. Hyphenated tags must use `modify tags:...`.

Experiment tag vocabulary: `experiment`, `epic`, `infra`, `meta`, `agent-readable`, `human-steering`, `human-study`.

### Experiments

Web UI A/B experiments live under `project:eloquent +experiment` (tasks 22–49). They depend on task **23** (surfaces variant host + complete eval harness). See `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md` and `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`.

## OAuth smoke testing against the real Auth0 tenant

The account service's web shells (`/` and `/app/`) gate behind Auth0 OAuth. You can verify the **full real OAuth round-trip** — including Google sign-in — against either local dev or production using Playwright's `storageState` pattern. The owner only has to sign in once interactively; subsequent runs replay the saved cookies silently.

### Two scripts

- `npm run oauth:setup --prefix lib/account` — **one-time, headed.** Opens a Chromium window, navigates to the account login endpoint, waits for the owner to complete Auth0 + Google sign-in. When the browser settles back on the account origin, dumps cookies + localStorage to `lib/account/.auth/storage-state.json` (gitignored, lives only on the owner's machine).
- `npm run oauth:smoke --prefix lib/account` — **silent replay.** Loads the saved state into a fresh headless browser and asserts `/app/` serves, `/api/auth/me` returns the session, `/api/specialists/<id>` works with cookie-only, and `/` serves. Pass `HEADED=1` to watch the browser. Exits 0 if all checks pass.

### Local dev workflow

1. Start the account dev server: `npm run dev --prefix lib/account` (env in `lib/account/.env.local`, local Postgres `postgresql://smsbot:smsbot@localhost:5432/dial`).
2. `npm run oauth:setup --prefix lib/account` — sign in via Google in the Chromium window that opens.
3. `npm run oauth:smoke --prefix lib/account` — silent verification.

### Production smoke workflow

Same scripts; just point `ACCOUNT_BASE_URL` at production:

```
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:setup --prefix lib/account
```

Then:

```
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:smoke --prefix lib/account
```

State files for the two environments coexist in `lib/account/.auth/` — re-running `oauth:setup` overwrites the same `storage-state.json`, so capture and smoke against one environment at a time, or extend the scripts with a per-env path if you want both cached at once.

### When state expires

Auth0's universal session is ~24 h. Google sign-in cookies last longer. When `oauth:smoke` reports a bounce to Auth0, re-run `oauth:setup` to capture fresh state.

### What this does NOT do

CI does not run this — it requires a real human sign-in once. Use the **vitest** integration suite under `lib/account/test/` (mocked Auth0 + Postgres) and the **Playwright** e2e suite under `lib/account/tests/e2e/` (uses the `E2E_TEST_MODE` dev-login bypass) for CI-shaped coverage of the routing contract. The storageState harness is for owner-on-laptop end-to-end verification only.

Full docs: `lib/account/scripts/README.md`.

## Infra CLIs you can use

This machine is auth'd into the production-facing CLIs the eloquent stack
depends on. Prefer the CLI over surfacing manual steps when you can.

| CLI | What | Auth |
|---|---|---|
| `doctl` | DigitalOcean (droplets, managed Postgres) | `DIGITALOCEAN_ACCESS_TOKEN` in `.env.local` at the repo root. Set inline: `DIGITALOCEAN_ACCESS_TOKEN=$(grep DIGITALOCEAN_ACCESS_TOKEN .env.local | cut -d= -f2) doctl databases list` |
| `auth0` | Auth0 tenant + applications | `auth0 tenants list` shows the active tenant (`dev-ymbupn5ncfbvxu3j.us.auth0.com`, served as the custom domain `auth.eloquentanalytics.com`). Use `--no-input --json` everywhere — interactive mode hangs in this harness |
| `stripe` | Stripe (webhooks, products, events) | `stripe config --list` shows the active account (`acct_1SMhZOF3rZgZ4Ssj`, live mode). Use `--api-key` if you need a different mode |
| `gh` | GitHub | already configured for the `eloquentanalytics/eloquentmonorepo` repo |
| Cloudflare API | DNS edits on `eloquentanalytics.com` (zone id `c908fb3e1faf7b4396e783646a17f3ec`) | No `cf` CLI — use `curl -H "Authorization: Bearer $CF_API_TOKEN_ZONE_DNS" https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records`. Token lives at `/Users/philipodonnell/Projects/eloquentpoll/.env.local` under `CF_API_TOKEN_ZONE_DNS=cfut_…` (scoped to both `eloquentpolls.com` and `eloquentanalytics.com`) |
| SSH to Droplet | Production host (`161.35.130.140`) | `ssh -i ~/.ssh/eloquent_do root@161.35.130.140` — the **default** agent key is rejected; use this private key explicitly |

> **Always verify auth, not just install.** A CLI being on PATH (`which stripe`, `which doctl`) tells you nothing about whether its session is alive. Tokens expire silently and the first real call fails with a confusing error. Before relying on a CLI for a deploy step, run a cheap authenticated command:
>
> - `doctl databases list` (or any `doctl <resource> list`)
> - `auth0 tenants list` then `auth0 apps list --no-input --json | head -3`
> - `stripe config --list` then `stripe events list --limit 1` — `config --list` only shows what's on disk, not whether the token is still valid
> - `curl -s -H "Authorization: Bearer $CF_API_TOKEN_ZONE_DNS" "https://api.cloudflare.com/client/v4/user/tokens/verify" | grep success`
> - SSH: `ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 hostname`
>
> When a call fails, surface that to the user *before* you propose a deploy plan that depends on the CLI.
>
> **Prefer the REST API over the CLI when a long-lived service key is at hand.** CLIs like `stripe` and `auth0` cache device-flow tokens that expire on their own clock. If a `.env*` already gives you a `sk_live_…` (Stripe), Management API token (Auth0), API key (DO), etc., skip the CLI and `curl` the REST API directly — the call won't break a week from now when the cached OAuth token rolls over. Examples:
>
> ```
> # Stripe REST instead of stripe CLI
> SK=$(grep ^STRIPE_SECRET_KEY /Users/philipodonnell/Projects/eloquentpoll/.env.production | cut -d= -f2)
> curl -s -u "$SK:" https://api.stripe.com/v1/webhook_endpoints
>
> # Cloudflare REST instead of any cf tool
> CF=$(grep CF_API_TOKEN_ZONE_DNS /Users/philipodonnell/Projects/eloquentpoll/.env.local | cut -d= -f2)
> curl -s -H "Authorization: Bearer $CF" "https://api.cloudflare.com/client/v4/zones/<id>/dns_records"
> ```

The polls service's `.env.local` at `/Users/philipodonnell/Projects/eloquentpoll/.env.local` also holds working values for `DATABASE_URL`, `AUTH0_DOMAIN`, etc. — useful when you need a known-good reference for a value the account service shares with polls.

Common non-interactive patterns:

```
# List Auth0 apps (always pipe through grep — the JSON output has a header line)
auth0 apps list --no-input --json | tail -n +2

# Auth0 patch a field the CLI doesn't expose directly
auth0 api patch "clients/<client-id>" --data '{"is_first_party": true}'

# Create DO Postgres user
DIGITALOCEAN_ACCESS_TOKEN=$(grep DIGITALOCEAN_ACCESS_TOKEN .env.local | cut -d= -f2) \
  doctl databases user create <db-id> <username>

# Create Stripe webhook endpoint
stripe webhook_endpoints create \
  --url https://account.eloquentanalytics.com/api/webhooks/stripe \
  --enabled-events checkout.session.completed

# Cloudflare DNS A record
CF=cfut_…
curl -X POST -H "Authorization: Bearer $CF" -H "Content-Type: application/json" \
  "https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records" \
  --data '{"type":"A","name":"sub","content":"1.2.3.4","ttl":300,"proxied":false}'
```

## Auth0 management via CLI

Auth0 CLI is logged into the `dev-ymbupn5ncfbvxu3j.us.auth0.com` tenant, which serves `auth.eloquentanalytics.com` as its custom domain — so both polls and account run against the **same** tenant. Each service has its own application:

- `Eloquent Analytics` — polls (client `F44ZgZrk...`)
- `Eloquent Account` — account (client `yzmpfwwt...`), `is_first_party: true`, callbacks for both prod (`https://account.eloquentanalytics.com/api/auth/callback`) and dev (`http://localhost:3300/api/auth/callback`)

Useful commands (non-interactive, do not hang on the TUI):

```
auth0 apps list --no-input --json
auth0 apps show <client-id> --no-input --json
auth0 api patch "clients/<client-id>" --data '{"is_first_party": true}'
```

The CLI does not expose `is_first_party` directly — use the raw `auth0 api patch clients/...` route.
