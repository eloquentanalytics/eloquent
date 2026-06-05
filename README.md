# Eloquent

A mono micro repo of independently deployable services that together provide AI-powered polling, inference routing, and agent-facing surface discovery.

## Services

### polls

User-facing API for creating and running polls. Accepts poll definitions, fans out inference requests to the complete service via its async queue, tallies results, and serves them over REST and MCP. Built on Hono and Drizzle ORM, backed by Postgres (`polls` schema). Handles Auth0 login, Stripe billing, and Cloudflare R2 file storage.

### complete

OpenAI-compatible completion API. Exposes both a synchronous `/v1/chat/completions` endpoint and a Redis-backed async queue at `/v1/queue/*`. Validates requests against an in-memory model registry, synthesizes capabilities (search, reasoning, tools) across heterogeneous providers, and dispatches to an upstream provider. Authenticates requests via API keys stored in the `account` service (read via the documented hot-path exception, written through account's HTTP API). Integrates Brave Search for web-search-augmented completions. A migration toward a sync-only DB-polled job-board model with external claimer agents is in progress (see `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md`).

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
                   │          complete service             │
                   │                                      │
                   │  Redis queue → worker → upstream     │
                   │       ↓                              │
                   │  Anthropic / OpenAI / Google / …     │
                   └──────────────────────────────────────┘

                   ┌──────────────────────────────────────┐
                   │         surfaces library              │
                   │                                      │
                   │  Imported by both polls and complete  │
                   │  as middleware for tool-call routing  │
                   └──────────────────────────────────────┘
```

Polls never calls LLM providers directly. It submits jobs to complete's async queue (`POST /v1/queue/chat/completions`), then polls for results (`GET /v1/queue/status/{jobId}`) with a 5 s initial interval that backs off to 10 s after 60 s, timing out at 300 s. Both polls and complete import the surfaces library. Polls registers its own surfaces and backend handlers. Complete does the same, adding its `complete_chat` tool to the shared surface routing.

## Deployment model

One Docker image contains all three services. The environment variable `ELOQUENT_SERVICE` selects which service boots. The other services' code never loads.

```
ELOQUENT_SERVICE=polls    → node dist/index.js        (lib/polls)
ELOQUENT_SERVICE=complete → node --import tsx src/main.ts  (lib/complete)
ELOQUENT_SERVICE=surfaces → npm start                  (lib/surfaces/site)
```

### Docker Compose on DigitalOcean

A single DigitalOcean Droplet runs `docker-compose.yml`. Caddy sits in front as a reverse proxy, terminating TLS and routing by subdomain:

| Subdomain | Container | Port |
|-----------|-----------|------|
| `polls.eloquentanalytics.com` | polls | 3000 |
| `poll.eloquentanalytics.com` | polls | 3000 |
| `complete.eloquentanalytics.com` | complete | 3000 |
| `surfaces.eloquentanalytics.com` | surfaces | 3000 |
| `account.eloquentanalytics.com` | account | 3000 |

Supporting infrastructure: one in-container Redis (async queue + key cache) and one DigitalOcean managed Postgres database.

## Database

All services share a single Postgres database (`eloquent`). Each service owns a schema named after itself.

| Service | Schema | Key tables |
|---------|--------|------------|
| polls | `polls` | `users`, `ep_inputs`, `ep_results`, `poll_sessions`, `poll_feedback`, `api_keys`, `siwe_nonces` |
| complete | `complete` | (none currently — see `dev/DATA_MODEL.md`) |
| account | `account` | `specialists`, `api_keys`, `processed_events` |

Write isolation is enforced at the database layer with per-service roles. Each role has full read+write on its own schema and `SELECT`-only on every other schema. Cross-schema reads are granted only for the documented exceptions in `dev/DATA_MODEL.md`. Cross-schema writes are never granted; services delegate mutations through the owning service's HTTP API.

```sql
CREATE SCHEMA complete AUTHORIZATION complete;
ALTER ROLE complete SET search_path = complete, public;

-- Cross-schema SELECT (documented exception (a): hot auth path)
GRANT USAGE ON SCHEMA account TO complete;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO complete;
```

The `db/bootstrap.sql` file provisions roles, schemas, and grants. A bug in one service cannot write another service's data.

## Authentication

### Service-to-service

Polls authenticates with complete using a bearer token (`ELOQUENT_API_KEY`, prefixed `eqk-`). The key is injected into each container's environment. Complete validates it by reading `account.api_keys` directly under the documented hot-path exception, with an in-memory TTL cache in front.

Issued keys (for external consumers of complete) are generated via `POST /v1/admin/keys`, stored as SHA-256 hashes, and validated through the same auth middleware.

### User authentication (polls)

Auth0 handles human login (session cookies). Optional SIWE (Sign-In with Ethereum) support for wallet-based authentication.

## Environment variables

### polls

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection (`polls` role, `sslmode=require`) |
| `COMPLETE_BASE_URL` | Complete service origin (e.g. `http://complete:3000`) |
| `ELOQUENT_API_KEY` | Bearer token for complete API |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | Auth0 tenant config |
| `APP_BASE_URL` | Canonical origin for callbacks |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METER_ID`, `STRIPE_PRICE_ID` | Billing |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | File storage |
| `SENTRY_DSN`, `AXIOM_TOKEN`, `AXIOM_DATASET` | Observability (optional) |

### complete

| Variable | Purpose |
|----------|---------|
| `ELOQUENT_API_KEY` | Master key for this service's auth middleware |
| `REDIS_URL` | Redis connection (async queue + key cache) |
| `DATABASE_URL` | Postgres connection (`complete` role) for cross-schema reads from `account` |
| `ACCOUNT_BASE_URL` | Account service origin for delegated key writes |
| `ACCOUNT_API_KEY` | Bearer token for the account service |
| `LITELLM_BASE_URL` | Upstream provider proxy origin (used by `handler.ts` today; slated for replacement) |
| `LITELLM_MASTER_KEY` | Upstream provider proxy auth key |
| `BRAVE_API_KEY` | Brave Search (optional, enables web search) |
| `KEY_CACHE_TTL_MS` | In-memory key cache TTL (default `60000`) |

### surfaces

| Variable | Purpose |
|----------|---------|
| `BASE_URL` | Canonical origin for the catalog site |
| `PORT` | Listen port (default `3000`) |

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

cd lib/complete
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
│   ├── complete/             # completion service
│   │   ├── src/
│   │   │   ├── main.ts       # entry point
│   │   │   ├── server.ts     # Hono app + /v1/chat/completions
│   │   │   ├── handler.ts    # request normalization + provider dispatch
│   │   │   ├── models.ts     # default model profiles
│   │   │   ├── queue/        # Redis-backed async job queue
│   │   │   ├── auth/         # API key management + middleware
│   │   │   ├── litellm/      # upstream provider client
│   │   │   └── search/       # Brave Search integration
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
