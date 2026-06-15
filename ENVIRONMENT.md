# Environment

Two environments, same shape:

| | Laptop (dev) | Droplet (prod) |
|---|---|---|
| Host | macOS, services on `localhost:<port>` | One DigitalOcean Droplet `161.35.130.140` |
| Source | this checkout (`/Users/philipodonnell/Projects/eloquent`) | `/opt/eloquent` (rsync'd; not a git tree) |
| Process supervisor | `npm run dev --prefix lib/<service>` (tsx watch) | `docker compose` with the bundled `Dockerfile` |
| Front door | nothing — hit `localhost:<port>` directly | Caddy reverse-proxy by subdomain, auto-TLS via ACME (ZeroSSL / Let's Encrypt — Caddy picks) |
| Service env | `lib/<service>/.env.local` per service | one shared `/opt/eloquent/.env` consumed by every container |
| Postgres | local `postgresql://smsbot:smsbot@localhost:5432/dial` | DO managed Postgres `eloquent-db` (see below) |
| Persistence between sessions | filesystem | filesystem on Droplet + DO managed Postgres |

Both environments talk to the **same** Auth0 tenant, Stripe account, Cloudflare zone, and GitHub repo — there is no separate "dev tenant" for those services. We rely on per-application config, per-environment callback URLs, and Stripe's test-vs-live key split.

---

## External systems

### DigitalOcean

- **Token (Personal Access Token, all scopes).** Lives at `/Users/philipodonnell/Projects/eloquent/.env.local` as `DIGITALOCEAN_ACCESS_TOKEN=dop_v1_…`. The same token is also available as `DIGITALOCEAN_API_TOKEN`.
- **CLI**: `doctl` is installed and reads the token from env. There is no persistent `doctl auth init` state; every invocation needs the token in env.
- **Droplet**: `161.35.130.140`, name `eloquent`, region `nyc3`. SSH below.
- **Managed Postgres**: see *Postgres* section.

```bash
export DIGITALOCEAN_ACCESS_TOKEN=$(grep DIGITALOCEAN_ACCESS_TOKEN .env.local | cut -d= -f2)
doctl databases list
doctl compute droplet list
```

### Auth0

- **Tenant**: `dev-ymbupn5ncfbvxu3j.us.auth0.com`. Served to users via the **custom domain** `auth.eloquentanalytics.com`, so application configs set `AUTH0_DOMAIN=auth.eloquentanalytics.com`.
- **One application per service**. Each app has its own client id, its own client secret, and its own list of allowed callback URLs (which include both prod and `http://localhost:<port>` so the same app serves both environments).
- **CLI**: `auth0` (logged in interactively against the tenant via device-flow once). The CLI cache expires occasionally; re-run `auth0 login` if a command returns "token expired". For scripting, prefer the Management API via `auth0 api ...` over per-resource subcommands when the latter doesn't expose a flag you need.

```bash
auth0 tenants list                                  # shows the active tenant
auth0 apps list --no-input --json | tail -n +2 | jq '.[] | {name, client_id}'
auth0 apps show <client-id> --reveal-secrets --json --no-input
auth0 api patch "clients/<client-id>" --data '{"is_first_party": true}'
```

Sign-in options (Google, etc.) are configured on the connection level inside the tenant — not per app — and are shared across every Eloquent service.

### Stripe

- **Account**: `acct_1SMhZOF3rZgZ4Ssj`.
- **Live mode** for production traffic, **test mode** for local. Each service has its **own webhook endpoint** with its own signing secret. Polls's webhook secret is `STRIPE_WEBHOOK_SECRET` on the Droplet; subsequent services use a namespaced key like `ACCOUNT_STRIPE_WEBHOOK_SECRET` and have docker-compose remap that to `STRIPE_WEBHOOK_SECRET` inside the container.
- **Keys** live in (in priority order):
  - `/Users/philipodonnell/Projects/eloquentpoll/.env.production` — `STRIPE_SECRET_KEY=sk_live_…`
  - `/Users/philipodonnell/Projects/eloquentpoll/.env.local` — `STRIPE_SECRET_KEY=sk_test_…`
- **CLI**: `stripe` is installed but uses a short-lived OAuth token via `stripe login`. For any non-interactive script, **bypass the CLI and curl the REST API** with one of the `sk_…` keys above — that's how `stripe webhook_endpoints create` works under the hood and the key never expires.

```bash
# Always-works pattern: REST API + live secret key
SK=$(grep ^STRIPE_SECRET_KEY /Users/philipodonnell/Projects/eloquentpoll/.env.production | cut -d= -f2)
curl -s -u "$SK:" https://api.stripe.com/v1/webhook_endpoints | jq '.data[] | {id, url, enabled_events}'

# Create a webhook for a new service
curl -s -u "$SK:" -X POST https://api.stripe.com/v1/webhook_endpoints \
  --data-urlencode "url=https://<svc>.eloquentanalytics.com/api/webhooks/stripe" \
  --data-urlencode "enabled_events[]=checkout.session.completed"
```

### Cloudflare (DNS)

- **Zones**: `eloquentanalytics.com` (id `c908fb3e1faf7b4396e783646a17f3ec`) and `eloquentpolls.com`. The first is what all production subdomains live under; the second carries the polls-product brand.
- **Auth**: scoped API token, **Zone:DNS:Edit** on both zones. Lives at `/Users/philipodonnell/Projects/eloquent/.env.local` as `CF_API_TOKEN_ZONE_DNS=cfut_…` (copied 2026-06-11 from the original at `/Users/philipodonnell/Projects/eloquentpoll/.env.local`, which still holds it too).
- **No CLI** is installed. Use `curl` against the REST API.
- **R2**: `R2_*` keys exist in the Droplet `.env` but no current compose service consumes them (pre-monorepo leftovers — see *Vestigial keys* below).

```bash
CF=$(grep CF_API_TOKEN_ZONE_DNS /Users/philipodonnell/Projects/eloquent/.env.local | cut -d= -f2)
ZONE=c908fb3e1faf7b4396e783646a17f3ec   # eloquentanalytics.com

# Verify the token works
curl -s -H "Authorization: Bearer $CF" "https://api.cloudflare.com/client/v4/user/tokens/verify" | jq .success

# Create an A record for a new subdomain pointing at the Droplet
curl -s -X POST -H "Authorization: Bearer $CF" -H "Content-Type: application/json" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/dns_records" \
  --data '{"type":"A","name":"<sub>","content":"161.35.130.140","ttl":300,"proxied":false}'
```

`proxied: false` matters — Caddy provisions the TLS certificate itself via HTTP-01, so the record must point straight at the Droplet, not through Cloudflare's proxy.

### Coinbase Developer Platform (x402 / USDC deposits)

- Used by **polls** (and the account x402 deposit surface, SPEC §6.6) for
  crypto deposits via the x402 facilitator.
- **Keys**: `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` in the Droplet `.env`,
  alongside `X402_FACILITATOR_URL` and `X402_RECEIVE_ADDRESS`. New keys come
  from the CDP dashboard (portal.cdp.coinbase.com) under the same account
  that owns the receive address — there is no CLI; it's dashboard-only.

### GitHub

- **Repo**: `eloquentanalytics/eloquentmonorepo`. Single monorepo, one branch (`main`) deploys.
- **Auth**: `gh` CLI logged into the org. `git push origin main` uses the system git credential helper.
- **Deploy trigger**: pushing to `main` does not auto-deploy; deploys are manual via the rsync flow described below.

```bash
gh repo view eloquentanalytics/eloquentmonorepo
gh pr list                      # impl-agent PRs awaiting /impl-review
```

Code changes flow through the three-skill chain in CLAUDE.md (`/architect` →
`/impl` → `/impl-review`): impl agents push `impl/<svc>-<task>` branches and
open PRs; the review gate merges with `--merge` (never squash) to preserve
the spec → test → src commit sequence.

### Postgres (DO managed)

- **Cluster**: `eloquent-db`, id `227f8ee1-0720-481a-a8ad-47255930bbdc`, Postgres 16, region `nyc3`, 1 node, 1 GB RAM.
- **Host**: `eloquent-db-do-user-38131214-0.j.db.ondigitalocean.com:25060`, SSL required.
- **Database**: `eloquent` (the actual app DB; `defaultdb` is unused).
- **One role + one schema per service**, provisioned by **`db/bootstrap.sql`** (idempotent — run it as `doadmin` with the per-role password `-v` vars; passwords must match the `*_DATABASE_URL`s in the Droplet `.env`). It creates roles + schemas + search_paths AND the **blanket cross-schema read matrix** (decision `dev/decisions/0003-blanket-read-grants.md`): every role gets USAGE+SELECT on every other schema, writes stay own-schema-only. Don't hand-run `CREATE SCHEMA` for new services — add them to the role array in bootstrap.sql and rerun. Verify after a rerun: the (owner,reader) USAGE pair count over the 10 roles (`polls`, `jobs`, `account`, `agents`, `models`, `tail`, `lookup`, `list`, `surfaces`, `pools`) should be 10×9 = 90. `pgcrypto` is enabled once per cluster.

```bash
# List users + DBs + the doadmin connection string with embedded password
doctl databases user list 227f8ee1-0720-481a-a8ad-47255930bbdc
doctl databases db list 227f8ee1-0720-481a-a8ad-47255930bbdc
doctl databases connection 227f8ee1-0720-481a-a8ad-47255930bbdc

# psql from the Droplet (no psql installed on the laptop)
URI='postgresql://doadmin:<pw>@eloquent-db-do-user-38131214-0.j.db.ondigitalocean.com:25060/eloquent?sslmode=require'
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 "docker run --rm -i postgres:16 psql '$URI' -c '\\dn' -c '\\du'"
```

### SSH to the Droplet

- Host: `161.35.130.140`. The **default agent key is rejected** — the Droplet only trusts the key at `~/.ssh/eloquent_do`.
- `BatchMode=yes` is safe for scripted reads; the host key is already in `~/.ssh/known_hosts`.

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 hostname
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 "cd /opt/eloquent && docker compose ps"
```

---

## Where secrets live (laptop)

Real secrets are gitignored. The repo's `*.env.example` files document the **shape**; the **values** live in unversioned `.env.local` / `.env.production` files. By priority:

| Path | What |
|---|---|
| `/Users/philipodonnell/Projects/eloquent/.env.local` | `DIGITALOCEAN_ACCESS_TOKEN`, `CF_API_TOKEN_ZONE_DNS` |
| `/Users/philipodonnell/Projects/eloquent/lib/<svc>/.env.local` | per-service local-dev env (Auth0 client id, Stripe test key, Postgres URL, etc.) |
| `/Users/philipodonnell/Projects/eloquentpoll/.env.local` | known-good reference values for shared things: `STRIPE_SECRET_KEY` (test), `CF_API_TOKEN_ZONE_DNS`, `AUTH0_DOMAIN`, `AUTH0_SECRET` |
| `/Users/philipodonnell/Projects/eloquentpoll/.env.production` | known-good live-mode `STRIPE_SECRET_KEY=sk_live_…` |

When you need a value that isn't already on disk, fetch it from the upstream system (Auth0/Stripe/CF API) rather than re-typing it from a dashboard.

## Where secrets live (Droplet)

Single shared `/opt/eloquent/.env`. Each service's docker-compose block remaps namespaced env keys into the unprefixed names the service code expects, e.g. `STRIPE_WEBHOOK_SECRET: ${ACCOUNT_STRIPE_WEBHOOK_SECRET}`. This lets two services on the same Droplet hold distinct signing secrets for the same logical variable without colliding.

Before editing `/opt/eloquent/.env`, take a timestamped backup:

```bash
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 \
  "cd /opt/eloquent && cp .env .env.bak.\$(date +%s)"
```

A malformed line keeps the next-restarted container in a crash loop — always `docker compose logs <svc> --tail 30` after `up -d`.

### Internal service keys — how to mint them

Since the eloquentsurfaces/auth adoption (2026-06-11, `lib/surfaces/spec/auth.md`)
every service authenticates the same three ways. When standing up a new
service or rotating:

| Key | What it is | How to get one |
|---|---|---|
| `ELOQUENT_API_KEY__<SVC>` | The service's **master key** (string-equality bypass in its own validator — never stored in any DB) | Generate locally: `node -e 'console.log("eqk-"+require("crypto").randomBytes(32).toString("base64url"))'` and append to the Droplet `.env` |
| `ACCOUNT_API_KEY__<SVC>` | Bearer the service uses when calling account over HTTP | Mint a **service key**: `curl -X POST https://account.eloquentanalytics.com/api/keys -H "Authorization: Bearer $ANY_EXISTING_SERVICE_KEY" -H "Content-Type: application/json" -d '{"label":"<svc>-service"}'` — the plaintext is shown once (containers don't publish ports to the Droplet host; use the public URL or `docker exec`) |
| `ACCOUNT_INTERNAL_SECRET` | Shared HMAC secret for account's internal write gate (`X-Account-Internal-Auth`) | One value, already in `.env`; inject into every adopter's compose stanza. The gate ALSO checks `ACCOUNT_INTERNAL_IP_ALLOWLIST` — the docker network CIDR must be in it or signed calls still 403 |

Optional everywhere: a service missing `ACCOUNT_INTERNAL_SECRET` keeps
working — gated writes throw client-side and `last_used_at` touches are
skipped (never failed requests).

### Vestigial keys (Droplet `.env`)

Present but consumed by **no current compose service** — pre-monorepo
leftovers (SMSBot / litellm-proxy era), candidates for pruning on the next
`.env` hygiene pass: `AXIOM_*` (log shipping retired 2026-06 — logging is
journald-only), `OPENROUTER_API_TOKEN`, `LITELLM_MASTER_KEY`,
`PROXY_API_KEY`, `R2_*`. Take the timestamped `.env` backup before pruning,
and remember a stale reference only *warns* at compose-interpolation time
(see below).

**`BRAVE_API_KEY` is NOT in that list** — keep it. It belongs to the jobs
service's synthetic web-search pipeline (spec §5.4/§5.5, `lib/jobs/dev/SEARCH.md`),
whose `src/search/` implementation existed at the monorepo's establishment
but was dropped in the job-board restructure (`24c7bc4`) while the spec
still documents it as landed. Restore-or-retire is tracked in Taskwarrior;
until that's resolved the key stays provisioned.

### Suffixed env-var naming pattern

Many env keys are **namespaced by which service is meant to consume them**, then re-mapped into the unprefixed name inside the container. Three suffix styles are in use:

| Suffix | Example | Means |
|---|---|---|
| `__<SVC>` | `ACCOUNT_AUTH0_CLIENT_ID` | The value the **`<svc>`** service should see as `AUTH0_CLIENT_ID`. Lets account + polls hold distinct Auth0 apps without overwriting each other. |
| `__<SVC>__POLLS` / `__COMPLETE` / `__ACCOUNT` | `ELOQUENT_API_KEY__COMPLETE`, `ACCOUNT_API_KEY__POLLS` | A bearer key by which **the named consumer** authenticates to **the named producer**. `ACCOUNT_API_KEY__POLLS` is the key polls uses when calling account. |
| `__INJECT_FOR_USE_BY_<SVC>_SERVICE` | `ELOQUENT_API_KEY__INJECT_FOR_USE_BY_POLLS_SERVICE` | Same logical key as the bare name, but explicitly injected into one service's container. Used when the bare name `ELOQUENT_API_KEY` is reserved for a different purpose or when the deployer wants the compose file to read self-documenting. |

The bare un-suffixed name (e.g. `ELOQUENT_API_KEY`, `AUTH0_DOMAIN`) is always also present, and is shared by every service that consumes the SAME logical value. When a suffixed alias exists, the compose file maps the suffix → unsuffixed name at the container boundary.

**Operational consequence:** if docker-compose.yml references `${ELOQUENT_API_KEY__INJECT_FOR_USE_BY_POLLS_SERVICE}` but `.env` only has the bare `ELOQUENT_API_KEY=` (or no value at all), polls boots with an empty string and crashes at `required()` in `config.ts`. Docker Compose only emits a *warning* — never a fatal — for the un-interpolated variable, so a stale `.env` can crash-restart-loop a container for hours before anyone notices. Run `bash scripts/audit-prod-env.sh` after every `.env` edit to catch this proactively.

## Deploy mechanism

`/opt/eloquent` is not a git working tree. Deploys are an `rsync` from this checkout:

```bash
rsync -avz --delete \
  --exclude='.git/' --exclude='node_modules/' --exclude='dist/' \
  --exclude='.env*' --exclude='.auth/' \
  -e "ssh -i ~/.ssh/eloquent_do" \
  /Users/philipodonnell/Projects/eloquent/ root@161.35.130.140:/opt/eloquent/
```

Important consequence: `rsync` replaces files with **fresh inodes**. Any container that bind-mounts a file (Caddy's `./Caddyfile:/etc/caddy/Caddyfile:ro`) keeps reading the OLD inode after rsync. After rsync, **recreate** any container whose bind-mounted files changed:

```bash
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 \
  "cd /opt/eloquent && docker compose up -d --force-recreate caddy"
```

`docker compose restart` and `docker compose exec caddy caddy reload` are **not** enough — the latter re-reads the in-container path, which is the stale inode.

## Verifying access before you depend on it

A CLI on PATH tells you nothing about whether its session is alive. Before any deploy-shaped script, run a cheap authenticated probe:

```bash
doctl databases list >/dev/null && echo "doctl ok"
auth0 tenants list >/dev/null && echo "auth0 ok"
curl -sf -u "$SK:" https://api.stripe.com/v1/charges?limit=1 >/dev/null && echo "stripe ok"
curl -sf -H "Authorization: Bearer $CF" https://api.cloudflare.com/client/v4/user/tokens/verify | grep -q '"success":true' && echo "cf ok"
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 hostname >/dev/null && echo "ssh ok"
```

If any one fails, surface that **before** designing the rest of the work — re-auth (and especially Stripe's expiring CLI token) is the most common blocker.
