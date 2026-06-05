# Stack

Services and infrastructure powering the Eloquent monorepo. Updated to reflect what is actually configured and deployed.

## Quick Reference

| Service | Role | Plan / Tier | Cost/mo |
|---|---|---|---|
| [DigitalOcean](https://digitalocean.com) | Droplet hosting, managed Postgres | Basic Droplet + DB cluster | ~$27 |
| [Caddy](https://caddyserver.com) | Reverse proxy, automatic TLS (Let's Encrypt) | Open source (in-container) | $0 |
| [Redis](https://redis.io) | Job queue (complete), API key cache | Open source (in-container) | $0 |
| [Cloudflare](https://cloudflare.com) | DNS, CDN, DDoS/WAF, R2 file storage | Free (+ ~$9/yr per .com) | ~$0.75 |
| [Auth0](https://auth0.com) | Authentication, social login (Google/GitHub) | Free (25k MAU) | $0 |
| [Stripe](https://stripe.com) | Billing credits, deposits, usage metering, webhooks | Free (% per txn) | $0 fixed |
| [x402](https://docs.x402.org) + [CDP](https://docs.cdp.coinbase.com) | HTTP 402 agentic USDC payments (Base) | Open standard + Coinbase | Usage only |
| [Axiom](https://axiom.co) | Structured logging (request/response + browser events) | Free (500 GB/mo) | $0 |
| [Brave Search](https://brave.com/search/api/) | Web search (via complete service) | Pay-per-query | Usage only |

### Not yet integrated (planned)

These appear in `.env.example` or documentation but have zero code integration today.

| Service | Role | Status |
|---|---|---|
| [PostHog](https://posthog.com) | Analytics, feature flags, session replay | Env vars in `.env.example`, no SDK installed |
| [Sentry](https://sentry.io) | Error tracking, performance monitoring | Env vars in `.env.example`, no SDK installed |
| [Resend](https://resend.com) | Transactional email | Env vars in `.env.example`, no SDK installed |
| [Mailgun](https://mailgun.com) | Inbound email, catch-all routing | Not configured |
| [BetterStack](https://betterstack.com) | Uptime monitoring | Not configured |
| [vanilla-cookieconsent](https://github.com/orestbida/cookieconsent) | Cookie consent banner | Not configured |

### What changed from the original STACK.md

The original document (written for the "eloquentcitations.com" new-site playbook) assumed a different stack (Neon for Postgres, a different upstream provider arrangement, a different hosting platform). The actual deployment diverged:

- **Database**: Neon replaced by DigitalOcean managed Postgres. Per-service schemas with least-privilege roles (`db/bootstrap.sql`). Eliminates Neon's per-project model; one shared DB with schema isolation.
- **LLM inference**: The `complete` service owns the inference path. It exposes an OpenAI-compatible `/v1/chat/completions` (sync) and a Redis-backed async queue at `/v1/queue/*`. Polls submits work to the queue and polls for results. Upstream provider routing and synthetic capability synthesis (search, reasoning, tools) live inside complete today; a migration toward a sync-only DB-polled job-board model with separate claimer agents is in progress (see `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md`).
- **Hosting**: Single DO Droplet running Docker Compose (Caddy + service containers + Redis). One image, differentiated by `ELOQUENT_SERVICE`.
- **New additions**: Caddy (TLS termination), Redis (in-container queue + cache), Brave Search (web search in complete), SIWE (wallet auth), CDP/Coinbase (x402 facilitator auth), account service (identity, keys, Stripe-backed balances).

---

## Deployment Model

Single path, single image, single DO Droplet. See `dev/SERVICE_ACTIVATION.md` and `dev/MONOREPO_SPEC.md` for full details.

### DigitalOcean Droplet + Docker Compose

One Droplet runs `docker-compose.yml`, which starts:
- **Caddy** — terminates TLS via Let's Encrypt, routes subdomains to service containers
- **surfaces** (`ELOQUENT_SERVICE=surfaces`) — catalog website
- **complete** (`ELOQUENT_SERVICE=complete`) — OpenAI-compatible completion API (sync + async queue)
- **polls** (`ELOQUENT_SERVICE=polls`) — poll creation, voting, billing
- **account** (`ELOQUENT_SERVICE=account`) — identity, keys, Stripe billing
- **Redis** — async job queue for complete + API key caching

Postgres is a separate DO managed database cluster. Per-service connection strings with least-privilege roles are set in `.env` (see `deploy/env.example`).

```
  Caddy (ports 80/443, auto TLS)
    ├── surfaces.eloquentanalytics.com  →  surfaces:3000
    ├── complete.eloquentanalytics.com  →  complete:3000
    ├── polls.eloquentanalytics.com     →  polls:3000
    └── account.eloquentanalytics.com   →  account:3000

  Redis (internal only, redis:6379)
  Postgres (DO managed, external)
```

---

## Per-Service Notes

### Cloudflare — DNS + CDN + R2

Domain registration at cost. DNS, CDN, DDoS, and WAF on the free plan. R2 (S3-compatible object storage) for file uploads, zero egress fees. Domains managed via `wrangler` CLI or REST API.

### Auth0 — Authentication

Single tenant, all apps share social connections. Per-app `client_id`/`client_secret` created via Management API. Social providers (Google, GitHub) configured once at the tenant level. JWKS-based RS256 token verification.

### Stripe — Billing

Single account, metadata-isolated per app. Stripe Billing Credits for prepaid balance. Usage metered via `STRIPE_METER_ID`. Webhook endpoints per service. Handles deposits, subscriptions, and balance checks.

### x402 + CDP — Agentic Payments

HTTP 402 payment protocol for AI agents. Agents pay per API call with USDC on Base (no signup required). CDP (Coinbase Developer Platform) provides facilitator authentication via Ed25519 JWT signing. Stripe remains the primary billing rail; x402 is a parallel rail for anonymous agent callers.

### complete service — OpenAI-compatible completion API

The `complete` service exposes `/v1/chat/completions` (sync) and `/v1/queue/*` (async). Requests are validated against an in-memory model registry, transformed for capability synthesis (search, reasoning, tools), and dispatched to an upstream provider. The async queue is Redis-backed (sorted set + claim/processing set + Lua dequeue, see `lib/complete/src/queue/`). Polls calls complete via the queue endpoints with adaptive polling.

### Axiom — Logging

`@axiomhq/js` middleware in polls buffers and ingests request/response logs every 10s. `@axiomhq/pino` transport in complete (optional, production only). Browser-side log proxy at `/api/log`. Free tier (500 GB/mo) is sufficient.

### Brave Search (via complete service)

Conditionally enabled if `BRAVE_API_KEY` is set. Used by the complete service for web search augmentation.

### Redis — Async queue + cache

In-container Redis (Docker Compose). Used by complete for the async chat-completion job queue (`eq:queue:pending` sorted set, `eq:job:{id}` hash, `eq:set:processing`, Lua atomic dequeue). Also used for API key caching on the auth hot path.

### SIWE — Wallet Authentication

Optional Sign-In with Ethereum for wallet-based auth. Configured via `SIWE_DOMAIN` and `SIWE_STATEMENT` on the polls service.

### PostgreSQL (DO Managed)

Single `eloquent` database with per-service schemas (`polls`, `account`, `complete`). Each role has full read+write on its own schema and `SELECT`-only on every other schema. Cross-schema reads exist only as documented exceptions (see `dev/DATA_MODEL.md`); cross-schema writes are never granted. Bootstrap script at `db/bootstrap.sql`. The `complete` schema was renamed from `eloquentcomplete` via `db/rename-complete.sql`; environments provisioned before the rename must run that script once before re-running `bootstrap.sql`. Polls uses Drizzle ORM; account and complete use postgres.js / node-postgres directly.

---

## Chosen Stack — Original Rationale

The sections below preserve the original decision rationale from when the stack was chosen. Some details (Neon, the original OpenRouter framing, the original hosting choice) no longer match the deployment, but the reasoning behind vendor selection remains useful context. Skip to the service you care about.

### Domain + DNS: Cloudflare

One account, one CLI (`wrangler` or REST API), covers: domain registration at cost price, full DNS record management, auto-SSL for any domain added, DDoS protection, WAF, and global CDN.

```bash
# Register a domain
curl -X POST "https://api.cloudflare.com/client/v4/accounts/{id}/registrar/domains/{domain}" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -d '{"auto_renew": true}'

# Add DNS A record
curl -X POST "https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -d '{"type":"A","name":"@","content":"76.76.21.21","proxied":true}'
```

### Hosting: DigitalOcean

Persistent Node.js server with no cold starts or serverless limits. Framework: Hono with `@hono/node-server`. Deploys via `docker compose pull && docker compose up -d`.

### Auth: Auth0

Zero per-site OAuth work after initial tenant setup. Management API creates new applications per site; all configured social providers carry over automatically.

```bash
# Create a new Auth0 application for a new site
curl -X POST "https://$AUTH0_DOMAIN/api/v2/clients" \
  -H "Authorization: Bearer $AUTH0_MGMT_TOKEN" \
  -d '{"name":"eloquentpoll.com","app_type":"regular_web","callbacks":["https://eloquentpoll.com/api/auth/callback"]}'
```

### Payments: Stripe + x402

Stripe handles human accounts and prepaid balances. x402 lets agents pay per call over HTTP 402 with USDC, no signup required. One Stripe account, per-site isolation via `metadata.site_id`.

```bash
# Register a webhook endpoint
curl -X POST "https://api.stripe.com/v1/webhook_endpoints" \
  -u "$STRIPE_SECRET_KEY:" \
  -d url="https://polls.eloquentanalytics.com/api/webhooks/stripe" \
  -d "enabled_events[]=payment_intent.succeeded" \
  -d "enabled_events[]=customer.subscription.updated"
```

### Logs: Axiom

Direct integration via Axiom SDK. Structured logs sent from the app. Free tier (500 GB ingest/mo) covers all services.

```typescript
import { Axiom } from "@axiomhq/js";
const axiom = new Axiom({ token: process.env.AXIOM_TOKEN });
axiom.ingest("eloquentpoll-logs", [{ level: "info", message: "...", ... }]);
```

### File Storage: Cloudflare R2

S3-compatible, zero egress fees. One account covers all sites. Used for user-uploaded files.
