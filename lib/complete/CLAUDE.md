# CLAUDE.md

## Project

EloquentComplete is an OpenAI-compatible completion service in front of LiteLLM that normalizes and synthesizes capabilities (search, reasoning, tools) across heterogeneous AI providers. Any OpenAI-compatible request can be addressed to it synchronously (the caller blocks for the response) or asynchronously over the queue — and blocking requests are themselves served off the same queue.

**Stack:** TypeScript, Hono, @hono/zod-openapi, Node.js, optional Redis queue.

## Commands

```
npm test                    # unit/contract/mocked/snapshot/property (offline, fast)
npm run test:integration    # live tests against LiteLLM + Brave (needs .env.local)
npm run build               # tsc
npm start                   # node --import tsx src/main.ts
```

## Env vars

Loaded from `.env.local` (not auto-loaded — source manually or use `export $(cat .env.local | xargs)`).

Key variables: `LITELLM_BASE_URL`, `LITELLM_MASTER_KEY`, `BRAVE_API_KEY`, `ELOQUENT_API_KEY`, `REDIS_URL`, `DATABASE_URL`, `KEY_CACHE_TTL_MS`, `LITELLM_MODEL_INFO_SCHEMA_SETTING_NAME`.

### Auth

- `ELOQUENT_API_KEY` is the **master** key (always prefixed with `eqk-`). It authorizes all `/v1/*` endpoints and admin key-management routes.
- **Issued keys** (`eqk-<random>`, URL-safe base64 of 32 crypto-random bytes) can be minted via admin APIs when a key store is configured. Only a SHA-256 hash is stored; the plaintext is shown once at issuance.
- **Key store backend** (in precedence order):
  - `DATABASE_URL` set → Postgres-backed store in the shared `litellm-db`, schema `eloquentcomplete`, table `eloquentcomplete.api_keys`. This is the production path.
  - else `REDIS_URL` set → Redis-backed store (`eqk:*` keys).
  - else no store → key admin endpoints return 503 (`requires a configured key store`). The master key still works.
- The hot auth path reads through an in-memory TTL cache (`KEY_CACHE_TTL_MS`, default `60000`), so validation does not hit the store on every request. Revocations propagate within the TTL (and immediately on the instance that performed them).
- Admin key APIs (master key + a key store required): `POST /v1/admin/keys`, `GET /v1/admin/keys`, `DELETE /v1/admin/keys/{id}`.

### Shared Postgres (schema-per-service)

EloquentComplete shares the litellm-proxy Postgres instance. Each service owns one schema and may **read every schema but write only its own**, enforced by Postgres roles/grants. EloquentComplete connects as the dedicated `eloquentcomplete` role and owns the `eloquentcomplete` schema. Provision the role, schema, and grants once with [`db/eloquentcomplete-bootstrap.sql`](db/eloquentcomplete-bootstrap.sql); the app creates its own tables (`CREATE TABLE IF NOT EXISTS`) on startup. Because the DB lives in another Blueprint/region, `DATABASE_URL` is set manually to the external (SSL) connection string for that role.

## Deployment

- Production URL: `https://eloquentcomplete.onrender.com`
- Production API key: `eqk-REPLACE_WITH_PRODUCTION_KEY`
- Deploys automatically on push to `main` via Render
- After pushing to main, **always poll the production endpoint until you have confirmed the new code is live**. Do not stop after `git push` and ask whether to check — just do it. Use a health or feature endpoint to verify. For example: `curl -H "Authorization: Bearer eqk-REPLACE_WITH_PRODUCTION_KEY" https://eloquentcomplete.onrender.com/v1/models`. Render deploys can take a few minutes; poll with retries and backoff until you get a response that proves the new code is running.

## Code style

- ESM (`"type": "module"`) with `.js` extensions in imports
- Zod + OpenAPI route definitions via `createRoute()` / `app.openapi()`
- Route registration pattern: define routes in a `routes.ts` file, export a `register*Routes(app, deps)` function, wire it in `main.ts`
- Bearer auth and rate limiting are applied to `/v1/*` in `server.ts`

## Key paths

- `src/main.ts` — entry point, wires deps
- `src/server.ts` — Hono app factory, chat completions route
- `src/handler.ts` — core orchestrator
- `src/litellm/` — LiteLLM client, types, profile building
- `src/models/routes.ts` — GET /v1/models (managed model listing)
- `src/auth/` — API key generation, validation, Redis store, admin routes
- `src/queue/` — async job queue (Redis-gated)
- `src/transform/` — request/response transforms
- `src/search/` — synthetic search (Brave backend)
- `tests/` — see `dev/TESTING.md` for the full testing pyramid

## Testing discipline

See `dev/TESTING.md` for layer ownership. Before adding a test, check the table there to find the right layer. Do not duplicate assertions across layers.
