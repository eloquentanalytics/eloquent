# CLAUDE.md

## Project

Jobs is the platform's **inference job board** (formerly `lib/complete`; the `complete` name is being freed for a future synthesis orchestrator). Callers send OpenAI-compatible chat-completion requests; workers (any LLM client, anywhere — paid API proxies, vLLM nodes, local models) poll the service, claim jobs with a lease, run inference, and post results back. The synchronous endpoint `POST /v1/chat/completions` is a thin facade that posts a job and long-polls until the result is ready (or returns `202` once the wait budget expires). The async job board lives under `/v1/jobs/*`. See `spec/SPEC.md` §1 for the authoritative purpose statement.

**Stack:** TypeScript, Hono, `@hono/zod-openapi`, Node.js, Postgres. (No Redis. The dependency is still in `package.json` but no `src/` module imports it.)

## Commands

```
npm test                    # vitest unit (offline, no env)
npm run test:integration    # vitest integration (needs .env.local + live Postgres)
npm run test:watch          # unit in watch mode
npm run build               # tsc
npm start                   # node --import tsx src/main.ts
npm run smoke               # build + node scripts/smoke-job-board.mjs
```

## Local issue tracker

Taskwarrior is available on this machine. See repo-root `CLAUDE.md` § Local issue tracker for syntax (especially hyphenated tags and `task help add` vs `task add --help`).

## Env vars

What `src/main.ts` actually reads at boot:

- `ELOQUENT_API_KEY` — master key (prefix `eqk-`) for `/v1/*` and admin routes
- `MASTER_CALLER_SPECIALIST_ID` — specialist id the master-key caller path posts jobs under
- `DATABASE_URL` — Postgres connection (`jobs` role); required
- `ACCOUNT_BASE_URL`, `ACCOUNT_API_KEY` — delegated writes to the account service; required
- `ACCOUNT_INTERNAL_SECRET` — optional HMAC secret for account's internal-gated endpoints (e.g. `POST /api/keys/touch`); without it `touchLastUsed` degrades to a logged no-op
- `KEY_CACHE_TTL_MS` — in-memory key cache TTL (default `60000`)
- `WAIT_BUDGET_MS`, `POLL_INTERVAL_MS`, `JOB_DEADLINE_MS`, `CLAIM_WINDOW_MS`, `SWEEP_INTERVAL_MS` — job board timing knobs
- `PORT`, `NODE_ENV`, `BASE_URL` / `JOBS_BASE_URL` (legacy `COMPLETE_BASE_URL` still read as a logged-deprecation fallback) — bind port, env tag, canonical public origin for surfaces
- `LOG_LEVEL`, `TRACE_BUFFER_SIZE` — observability tuning

`.env.local` is not auto-loaded; source it manually before `npm start`.

### Auth

Auth is **delegated to `eloquentsurfaces/auth`** — there is no hand-rolled validator in this service. `src/server.ts` builds a `KeyValidator` via `createKeyValidator` and mounts it on `/v1/*` with `createAuthMiddleware`. Reads go through an in-memory TTL cache (`KEY_CACHE_TTL_MS`, default `60000`); revocations propagate within the TTL.

- **Master key** (`ELOQUENT_API_KEY`, prefix `eqk-`) bypasses the cache and the `account.api_keys` lookup entirely. Used for admin key-management routes and the master-caller smoke path.
- **Issued keys** are stored in `account.api_keys` (SHA-256 hash; plaintext shown once). The hot validation path reads via a direct cross-schema `SELECT` — documented hot-path exception (a) in `db/bootstrap.sql`. Writes (mint, revoke, touch) are delegated over HTTP via `AccountClient` from `eloquentsurfaces/auth`.

### Shared Postgres (schema-per-service)

Jobs owns the `jobs` schema in the shared `dial`/`eloquent` Postgres instance and connects as the `jobs` role. The only cross-schema reads are `SELECT` on `account.api_keys` and `account.specialists` (the hot-path auth exception). No cross-schema writes are ever attempted — account writes go through `AccountClient`. Provisioning lives in [`db/bootstrap.sql`](../../db/bootstrap.sql). `src/schema.ts` is idempotent and runs on boot.

## Code style

- ESM (`"type": "module"`) with `.js` extensions in imports
- Zod + OpenAPI route definitions via `createRoute()` / `app.openapi()`
- Route registration pattern: export `register*Routes(app, deps)` from a routes file; wire it in `main.ts`
- Bearer auth and rate limiting are applied to `/v1/*` in `server.ts`

## Key paths

- `src/main.ts` — entry point; reads env, builds pool, wires `AccountClient`, mounts surfaces + web shells, starts the sweeper
- `src/server.ts` — Hono app factory, `/v1/chat/completions` sync facade, auth + rate-limit middleware
- `src/handler.ts` — sync facade orchestration (`postJob` + `waitForTerminal`)
- `src/jobs.ts` — job board core: post, claim, heartbeat, result, release, `sweepStale`
- `src/jobs-routes.ts` — `/v1/jobs/*` (client) and `/v1/jobs/next` + worker endpoints, plus the admin inspector route
- `src/schema.ts` — Postgres DDL for the `jobs` schema (schema-agnostic; resolves via the role search_path); idempotent
- `src/audit.ts` — job lifecycle audit ledger
- `src/auth/` — `routes.ts` (admin key APIs), `middleware.ts`, `pg-sql-adapter.ts` (pool → surfaces sql adapter)
- `src/web/mount.ts` — agent console at `/`, operator dashboard at `/app/`
- `src/surfaces-mount.ts` — discovery surfaces via `eloquentsurfaces` (`llms.txt`, `robots.txt`, `/.well-known/*`, `/api/surfaces`, `/api/openapi`)
- `src/observability/` — `createLogger` (journald-only via `eloquentsurfaces/logger`), `TraceBuffer`, admin trace routes
- `src/rate-limit.ts` — per-key in-memory rate limiter on `/v1/*`
- `src/worker-sdk.ts` — reference worker client used by the smoke script

## Testing

Two configs, two layers:

- `test/unit/**` — `npm test`. Offline, no env vars, ~seconds. Covers auth wiring, jobs state machine, surfaces shape, request logger, web shells.
- `test/integration/**` — `npm run test:integration`. Needs `.env.local` and a live Postgres. Currently exercises the auth integration path.

See `dev/TESTING.md` for the layer ownership table. Before adding a test, check the table to find the right layer; do not duplicate assertions across layers.

## Trinity workflow

This service follows the monorepo's spec → test → src three-commit cycle. `spec/`, `src/`, and `test/` are each **frozen units** — every commit touches exactly one of the three. CLAUDE.md is not part of the frozen triple and may be updated in standalone `docs(lib/jobs): …` commits. See repo-root `CLAUDE.md` § Multi-agent development workflow.
