# CLAUDE.md

## Project

Complete is an OpenAI-compatible completion service. It normalizes and synthesizes capabilities (search, reasoning, tools) across heterogeneous upstream providers. Any OpenAI-compatible request can be addressed to it synchronously (`/v1/chat/completions`, the caller blocks for the response) or asynchronously over the queue (`/v1/queue/*`) — and blocking requests are themselves served off the same queue. A migration toward a sync-only DB-polled job-board model with external claimer agents is in progress (see `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md`).

**Stack:** TypeScript, Hono, @hono/zod-openapi, Node.js, Postgres, Redis.

## Commands

```
npm test                    # unit/contract/mocked/snapshot/property (offline, fast)
npm run test:integration    # live tests (needs .env.local)
npm run build               # tsc
npm start                   # node --import tsx src/main.ts
```

## Local issue tracker

Taskwarrior is available on this machine. See repo-root `CLAUDE.md` § Local issue tracker for syntax (especially hyphenated tags and `task help add` vs `task add --help`).

## Env vars

Loaded from `.env.local` (not auto-loaded — source manually or use `export $(cat .env.local | xargs)`).

Key variables:
- `ELOQUENT_API_KEY` — master key (prefix `eqk-`) for `/v1/*` and admin routes
- `DATABASE_URL` — Postgres connection (`complete` role) for the cross-schema read of `account.api_keys`
- `ACCOUNT_BASE_URL`, `ACCOUNT_API_KEY` — for delegated key writes to the account service
- `REDIS_URL` — Redis connection for the async job queue and the key cache
- `LITELLM_BASE_URL`, `LITELLM_MASTER_KEY` — upstream provider proxy used by `handler.ts` today (slated for replacement; see the implementation plan)
- `BRAVE_API_KEY` — Brave Search (optional)
- `KEY_CACHE_TTL_MS` — in-memory key cache TTL (default `60000`)

### Auth

- `ELOQUENT_API_KEY` is the **master** key (always prefixed with `eqk-`). It authorizes all `/v1/*` endpoints and admin key-management routes.
- **Issued keys** (`eqk-<random>`, URL-safe base64 of 32 crypto-random bytes) are minted by delegating to the account service's `POST /api/keys`. Only a SHA-256 hash is stored; the plaintext is shown once at issuance.
- **Key store** — keys live in `account.api_keys`. Reads use a direct cross-schema `SELECT` (documented hot-path exception (a) in `db/bootstrap.sql` and `dev/DATA_MODEL.md`). Writes are delegated to account over HTTP via `src/auth/account-client.ts`.
- The hot auth path reads through an in-memory TTL cache (`KEY_CACHE_TTL_MS`, default `60000`), so validation does not hit the store on every request. Revocations propagate within the TTL (and immediately on the instance that performed them).
- Admin key APIs (master key required): `POST /v1/admin/keys`, `GET /v1/admin/keys`, `DELETE /v1/admin/keys/{id}`.

### Shared Postgres (schema-per-service)

Complete shares the `eloquent` Postgres instance. Each service owns one schema with full read+write on its own schema and `SELECT`-only on every other schema. Cross-schema reads are granted only for documented exceptions; cross-schema writes are never granted. Complete connects as the dedicated `complete` role and owns the `complete` schema. Provisioning lives in [`db/bootstrap.sql`](../../db/bootstrap.sql); for environments provisioned before the `eloquentcomplete` → `complete` rename, run [`db/rename-complete.sql`](../../db/rename-complete.sql) first.

## Code style

- ESM (`"type": "module"`) with `.js` extensions in imports
- Zod + OpenAPI route definitions via `createRoute()` / `app.openapi()`
- Route registration pattern: define routes in a `routes.ts` file, export a `register*Routes(app, deps)` function, wire it in `main.ts`
- Bearer auth and rate limiting are applied to `/v1/*` in `server.ts`

## Key paths

- `src/main.ts` — entry point, wires deps
- `src/server.ts` — Hono app factory, chat completions route
- `src/handler.ts` — core orchestrator (validation, transforms, provider dispatch)
- `src/litellm/` — upstream provider client, types, profile building
- `src/models/routes.ts` — GET /v1/models (managed model listing)
- `src/auth/` — API key validation; reads `account.api_keys` directly (hot-path exception), delegates writes to the account service via `src/auth/account-client.ts`
- `src/queue/` — Redis-backed async job queue
- `src/transform/` — request/response transforms
- `src/search/` — synthetic search (Brave backend)
- `test/` — see `dev/TESTING.md` for the full testing pyramid

## Testing discipline

See `dev/TESTING.md` for layer ownership. Before adding a test, check the table there to find the right layer. Do not duplicate assertions across layers.
