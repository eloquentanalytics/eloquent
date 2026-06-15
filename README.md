# Eloquent

A mono micro repo of independently deployable services that together provide AI-powered polling, inference routing, and agent-facing surface discovery.

## Services

### polls

User-facing API for creating and running polls. Accepts poll definitions, fans out inference requests to the complete service via its async queue, tallies results, and serves them over REST and MCP. Built on Hono and Drizzle ORM, backed by Postgres (`polls` schema). Handles Auth0 login, Stripe billing, and Cloudflare R2 file storage.

### jobs

Inference job board (formerly `lib/complete`; the `complete` name is being freed for a future synthesis orchestrator). Exposes an OpenAI-compatible synchronous `/v1/chat/completions` facade and an async job board at `/v1/jobs/*`. Callers submit jobs; workers (any LLM client, anywhere) poll, claim with a lease, run inference, and post results back. Authenticates requests via API keys stored in the `account` service (read via the documented hot-path exception, written through account's HTTP API). See `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md` for the broader orchestration roadmap.

### surfaces

Framework-neutral library that turns inbound HTTP requests into tool calls routed to a backend. Provides builtin surfaces for `robots.txt`, `llms.txt`, agent homepages, MCP server cards, and an API catalog. Also ships a standalone reference website (`lib/surfaces/site/`) that lets people browse the surface catalog.

## Service relationships

```
                   ┌──────────────────────────────────────┐
                   │            polls service              │
                   │                                      │
                   │  POST /api/poll                      │
                   │    ↓                                  │
                   │  eloquent-queue-client                │
                   └──────┬──────────────┬────────────────┘
                          │              │
      submit job          │              │  poll status
  POST /v1/queue/         │              │  GET /v1/queue/
  chat/completions        │              │  status/{jobId}
                          ▼              ▼
                   ┌──────────────────────────────────────┐
                   │            jobs service               │
                   │                                      │
                   │  DB-polled job board                  │
                   │       ↓                              │
                   │  workers claim + fulfill externally  │
                   └──────────────────────────────────────┘

                   ┌──────────────────────────────────────┐
                   │         surfaces library              │
                   │                                      │
                   │  Imported by both polls and jobs      │
                   │  as middleware for tool-call routing  │
                   └──────────────────────────────────────┘
```

Polls fans out inference requests to the jobs service. Both polls and jobs import the surfaces library. Polls registers its own surfaces and backend handlers. Jobs does the same, adding its `complete_chat` tool to the shared surface routing.

## Deployment model

One Docker image contains all three services. The environment variable `ELOQUENT_SERVICE` selects which service boots. The other services' code never loads.

```
ELOQUENT_SERVICE=polls    → node dist/index.js        (lib/polls)
ELOQUENT_SERVICE=jobs     → node --import tsx src/main.ts  (lib/jobs)
ELOQUENT_SERVICE=surfaces → npm start                  (lib/surfaces/site)
```

### Docker Compose on DigitalOcean

A single DigitalOcean Droplet runs `docker-compose.yml`. Caddy sits in front as a reverse proxy, terminating TLS and routing by subdomain:

| Subdomain | Container | Port |
|-----------|-----------|------|
| `polls.eloquentanalytics.com` | polls | 3000 |
| `poll.eloquentanalytics.com` | polls | 3000 |
| `jobs.eloquentanalytics.com` | jobs | 3000 |
| `surfaces.eloquentanalytics.com` | surfaces | 3000 |
| `account.eloquentanalytics.com` | account | 3000 |

Supporting infrastructure: one in-container Redis (async queue + key cache) and one DigitalOcean managed Postgres database.

## Database

All services share a single Postgres database (`eloquent`). Each service owns a schema named after itself.

| Service | Schema | Key tables |
|---------|--------|------------|
| polls | `polls` | `users`, `ep_inputs`, `ep_results`, `poll_sessions`, `poll_feedback`, `api_keys`, `siwe_nonces` |
| jobs | `jobs` | `jobs`, `audit_events` |
| account | `account` | `specialists`, `api_keys`, `processed_events` |

Write isolation is enforced at the database layer with per-service roles. Each role has full read+write on its own schema and `SELECT`-only on every other schema. Cross-schema reads are granted only for the documented exceptions in `dev/DATA_MODEL.md`. Cross-schema writes are never granted; services delegate mutations through the owning service's HTTP API.

```sql
CREATE SCHEMA jobs AUTHORIZATION jobs;
ALTER ROLE jobs SET search_path = jobs, public;

-- Cross-schema SELECT (documented exception (a): hot auth path)
GRANT USAGE ON SCHEMA account TO jobs;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO jobs;
```

The `db/bootstrap.sql` file provisions roles, schemas, and grants. A bug in one service cannot write another service's data.

## Authentication

### Service-to-service

Polls authenticates with the jobs service using a bearer token (`ELOQUENT_API_KEY`, prefixed `eqk-`). The key is injected into each container's environment. The jobs service validates it by reading `account.api_keys` directly under the documented hot-path exception, with an in-memory TTL cache in front.

Issued keys (for external consumers of the jobs service) are generated via `POST /v1/admin/keys`, stored as SHA-256 hashes, and validated through the same auth middleware.

### User authentication (polls)

Auth0 handles human login (session cookies). Optional SIWE (Sign-In with Ethereum) support for wallet-based authentication.

## Environment variables

### polls

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection (`polls` role, `sslmode=require`) |
| `JOBS_BASE_URL` | Jobs service origin (e.g. `http://jobs:3000`) |
| `ELOQUENT_API_KEY` | Bearer token for jobs API |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | Auth0 tenant config |
| `APP_BASE_URL` | Canonical origin for callbacks |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METER_ID`, `STRIPE_PRICE_ID` | Billing |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | File storage |
| `SENTRY_DSN`, `AXIOM_TOKEN`, `AXIOM_DATASET` | Observability (optional) |

### jobs

| Variable | Purpose |
|----------|---------|
| `ELOQUENT_API_KEY` | Master key for this service's auth middleware |
| `DATABASE_URL` | Postgres connection (`jobs` role) for cross-schema reads from `account` |
| `ACCOUNT_BASE_URL` | Account service origin for delegated key writes |
| `ACCOUNT_API_KEY` | Bearer token for the account service |
| `BASE_URL` / `JOBS_BASE_URL` | Canonical public origin for surfaces |
| `KEY_CACHE_TTL_MS` | In-memory key cache TTL (default `60000`) |

### surfaces

| Variable | Purpose |
|----------|---------|
| `BASE_URL` | Canonical origin for the catalog site |
| `PORT` | Listen port (default `3000`) |

### agents

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection (`agents` role) |
| `ACCOUNT_BASE_URL`, `ACCOUNT_API_KEY` | Account service origin + bearer for delegated holds/specialist writes |
| `ELOQUENT_API_KEY` | Master key for this service's auth middleware |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | Auth0 application for agents |
| `APP_BASE_URL` | Canonical origin for callbacks (default `http://localhost:3000`) |
| `AGENTS_SCHEDULER_ENABLED` | Enable the run scheduler (default `true`) |
| `ACCOUNT_INTERNAL_SECRET` | HMAC secret for gated account writes (optional) |
| `TAIL_API_KEY`, `TAIL_BASE_URL` | Tail auto-whitelist on owner login (optional; `TAIL_BASE_URL` defaults to `http://tail:3000`) |

### tail

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection (`tail` role) |
| `ELOQUENT_API_KEY` | Master key the tail service accepts |
| `TAIL_OWNER_EMAIL` | Email that triggers the 24h IP auto-whitelist on login |
| `AUTH0_DOMAIN`, `TAIL_AUTH0_CLIENT_ID`, `TAIL_AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | Auth0 application for tail |
| `APP_BASE_URL` | Canonical origin for callbacks (default `http://localhost:3000`) |
| `JOURNAL_PATH` | Host journal mount the in-container `journalctl` follows |
| `TAIL_BUFFER_LINES`, `TAIL_KEEPALIVE_MS`, `TAIL_MAX_CONNECTIONS` | SSE buffer/keepalive/connection caps (defaults `1000` / `15000` / `20`) |

## Local development

### Scoping a work session

The first thing you do when picking up a service is lock the repo to that scope. This rewrites the managed block in the root `.gitignore` so every other `lib/*` service is ignored, and it flags those services `--skip-worktree` in the git index so already tracked files in them cannot be staged either. The result: while you are scoped to `polls`, git will not let changes to `complete` or `surfaces` sneak into a commit.

```bash
scripts/scope.sh polls      # focus on lib/polls
scripts/scope.sh --status   # show what is active
scripts/scope.sh --list     # list services
scripts/scope.sh --clear    # unlock everything again
```

Switching scope is just running the command again with a different name. Clearing it restores full write access across all services. The `.scope` file at the root always reflects the current state.

A note on why this uses two mechanisms rather than one. The `.gitignore` block alone stops brand new files in other services from being committed, but git ignores `.gitignore` rules for files it already tracks. The `--skip-worktree` flag covers that gap, so the lock holds whether or not the other service has been committed yet.

### Running a service

Every service is self-contained. Change into its directory and use its own scripts:

```bash
cd lib/polls
npm install
npm run dev          # tsx watch

cd lib/jobs
npm install
npm start            # node --import tsx src/main.ts

cd lib/surfaces
npm install
npm run site         # reference catalog website
```

### Adding another service

Copy the source into a new `lib/<name>/` directory, leaving out `node_modules`, `dist`, build artifacts, and real `.env` files. Keep the service's own `package.json`, `tsconfig.json`, and `.gitignore`. The nested `.gitignore` files keep working because git applies them per directory. Once the folder exists, `scripts/scope.sh <name>` will recognize it automatically.

## Repo layout

```
eloquent/
├── Dockerfile                # one image, all services
├── docker-compose.yml        # multi-container deployment
├── Caddyfile                 # TLS + subdomain routing
├── .gitignore                # global ignores + managed scope block
├── .scope                    # records the active scope (generated)
│
├── lib/
│   ├── polls/                # poll API service
│   │   ├── src/
│   │   │   ├── index.ts      # entry point
│   │   │   ├── config.ts     # env validation
│   │   │   ├── db/schema.ts  # Drizzle ORM schema
│   │   │   ├── lib/
│   │   │   │   ├── eloquent-queue-client.ts  # complete service client
│   │   │   │   └── model-registry.ts
│   │   │   ├── routes/       # Hono route handlers
│   │   │   └── surfaces/     # surface registrations
│   │   ├── .env.example
│   │   └── package.json
│   │
│   ├── jobs/                 # inference job board (formerly complete)
│   │   ├── src/
│   │   │   ├── main.ts       # entry point
│   │   │   ├── server.ts     # Hono app + /v1/chat/completions facade
│   │   │   ├── handler.ts    # sync facade orchestration
│   │   │   ├── jobs.ts       # job board core (post/claim/heartbeat/result)
│   │   │   ├── jobs-routes.ts # /v1/jobs/* routes
│   │   │   ├── auth/         # API key management + middleware
│   │   │   └── worker-sdk.ts # reference worker client
│   │   └── package.json
│   │
│   └── surfaces/             # surface library + catalog site
│       ├── src/
│       │   ├── index.ts      # library exports
│       │   ├── surfaces/     # builtin surface definitions
│       │   └── adapters/     # framework adapters (Hono)
│       ├── site/             # standalone reference website
│       └── package.json
│
├── db/
│   └── bootstrap.sql         # Postgres roles, schemas, grants
│
├── deploy/
│   ├── env.example           # docker-compose env template
│   └── do-ca.crt             # DigitalOcean managed DB CA cert
│
├── docker/
│   └── entrypoint.sh         # ELOQUENT_SERVICE dispatcher
│
├── dev/                      # architecture specs and notes
│
└── scripts/
    └── scope.sh              # monorepo scoping tool
```
