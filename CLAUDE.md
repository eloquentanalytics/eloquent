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

## Infra and external services

Read **`ENVIRONMENT.md`** at the repo root for the canonical inventory of
DigitalOcean, Auth0, Stripe, Cloudflare, GitHub, the managed Postgres cluster,
SSH to the Droplet, where secrets live on disk, and the rsync deploy
mechanism. Two rules from there worth keeping in your head while planning:

- **Verify auth before depending on a CLI.** A CLI on PATH tells you nothing
  about whether its token is still alive. Run a cheap authenticated probe
  (`doctl databases list`, `auth0 tenants list`,
  `curl -u "$SK:" https://api.stripe.com/v1/charges?limit=1`,
  `curl -H "Authorization: Bearer $CF" https://api.cloudflare.com/client/v4/user/tokens/verify`,
  `ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 hostname`)
  before you propose a deploy plan that depends on it.
- **Prefer the REST API over the CLI when a long-lived service key is at
  hand.** CLIs like `stripe` and `auth0` cache device-flow tokens that expire
  on their own clock. If a `.env*` already gives you a `sk_live_…`, a
  Management API token, a DO PAT, etc., `curl` the REST API directly — the
  call won't break a week later when the cached OAuth token rolls over.
