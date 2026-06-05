# Eloquent App Template

A generic specification for building and deploying apps in the Eloquent Analytics ecosystem. Each app sends user input to multiple AI models and produces a result (via voting, consensus, or other domain-specific logic). Accounts and balances are shared across all apps. Executing this spec for a new use case should produce a fully functional live service where existing users can immediately transact using existing balance.

Live apps:
- **EloquentPoll** (eloquentpoll.com / poll.eloquentanalytics.com) — see `POLL_SPEC.md`
- **Eloquent Citations** (eloquentcitations.com / citations.eloquentanalytics.com)

---

## 1. What Is an Eloquent App

An Eloquent App is a standalone web service that:

- Accepts user input (a domain-specific request — e.g. a question with options, a claim with evidence, a document to review)
- Sends the input to multiple AI models for independent evaluation
- Aggregates model responses into a result (via algorithmic tally, majority vote, consensus, or other domain-specific logic)
- Debits the user's balance at cost for the inference used

Every Eloquent App shares the same user accounts, dollar balances, and authentication. A user who signs up on any Eloquent App can immediately use any other Eloquent App with their existing credentials and balance.

Each app gets two domains:
- `[tool].eloquentanalytics.com` (subdomain of the parent brand)
- `eloquent[tool].com` (dedicated vanity domain)

---

## 2. Shared Infrastructure

### 2.1 Shared Database Table

All Eloquent Apps connect to the same PostgreSQL database. One table is shared and must never be duplicated per app:

**`users`** --- one row per human across all apps
```sql
CREATE TABLE users (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth0_user_id           TEXT UNIQUE NOT NULL,  -- Auth0 user ID (auth0|xxx or google-oauth2|xxx)
  email                   TEXT NOT NULL,
  stripe_customer_id      TEXT UNIQUE,           -- Stripe Customer ID (cus_xxx)
  stripe_subscription_id  TEXT UNIQUE,           -- Stripe Subscription ID (sub_xxx)
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Profile data (name, avatar, email) is managed by Auth0 and read from the Auth0 session/token. The `users` table stores only the link between Auth0 identity, Stripe financial state, and app-specific foreign keys.

Deposits, usage tracking, and balance computation are managed entirely by Stripe Billing Credits (see Section 2.3). The database stores no financial state --- Stripe is the single source of truth for all money. Uploaded files are stored in Cloudflare R2, not in the database (see Section 2.4).

### 2.2 Shared Auth (Auth0)

All apps use the same Auth0 tenant. Social login providers (Google, GitHub, etc.) are configured once at the tenant level. When a new app is deployed, a new Auth0 Application is created via the Management API --- all configured social providers are immediately available to it with zero manual OAuth work.

#### 2.2.1 One-Time Setup (manual, once ever)

1. Create Auth0 tenant
2. Configure social connections (Google, GitHub, etc.) in the Auth0 dashboard
3. Create a Machine-to-Machine application for Management API access (used by deploy scripts)

#### 2.2.2 Per-App Setup (fully automated via API)

```
POST https://{AUTH0_DOMAIN}/api/v2/clients
  name: "eloquentcitations.com"
  app_type: "regular_web"
  callbacks: ["https://eloquentcitations.com/api/auth/callback"]
  allowed_logout_urls: ["https://eloquentcitations.com"]
  web_origins: ["https://eloquentcitations.com"]
```

The response includes `client_id` and `client_secret` --- inject these into the app's env vars. No manual dashboard steps, no touching Google Cloud Console.

#### 2.2.3 Auth Flow

1. User clicks "Sign in with Google" on any Eloquent App
2. App redirects to Auth0's Universal Login page
3. Auth0 handles the OAuth flow with Google (or other provider) and redirects back to the app's callback URL
4. The callback handler receives the Auth0 user profile (ID, email, name, avatar)
5. App upserts the `users` row using `auth0_user_id` as the key
6. Auth0 session token is stored; all subsequent API calls use `getAuthenticatedUser()` which resolves the user from session or test cookie

#### 2.2.4 Why Auth0 Over NextAuth.js

| Concern | NextAuth.js (self-hosted) | Auth0 |
|---------|--------------------------|-------|
| New site OAuth setup | Manual: add callback URL to Google Cloud Console per site | Automated: one API call creates an Application; social providers inherited |
| Social providers | Must configure each provider per app | Configure once at tenant level; all apps inherit |
| User management | Custom code | Built-in dashboard, audit logs, blocking, MFA |
| Session management | Custom JWT/cookie handling | Managed by Auth0 SDK |
| Multi-app user identity | Shared DB table + custom sync | Single Auth0 user across all apps automatically |

#### 2.2.5 Auth0 SDK Integration

Each app uses `openid-client` with custom Hono middleware:
- Auth routes (`/api/auth/login`, `/api/auth/callback`, `/api/auth/logout`, `/api/auth/me`) are implemented as Hono route handlers
- `getAuthenticatedUser()` resolves the user from the session cookie or test cookie (see Section 2.2.6)
- JWT verification via JWKS for API key / bearer token authentication

#### 2.2.6 Test Mode

Development only: when `E2E_TEST_MODE=true`, a `test-session-user-id` cookie bypasses Auth0 entirely. `getAuthenticatedUser()` checks for this cookie first, falling back to Auth0 session.

### 2.3 Shared Payments (Stripe Billing Credits)

All apps use the same Stripe account. Balance is managed entirely by Stripe Billing Credits --- no financial tables in PostgreSQL. Users prepay into a shared credit balance via Stripe Checkout; apps debit from it by sending Stripe Meter Events. Balance is fungible across all apps because all apps share the same Stripe Meter, Price, and credit scope.

#### 2.3.1 Stripe Objects (one-time setup)

These are created once in the Stripe dashboard or via API and shared by all Eloquent Apps:

| Object | Purpose | Key Config |
|--------|---------|------------|
| **Meter** (`mtr_xxx`) | Aggregates usage events across all apps | `event_name: "eloquent_usage"`, `aggregation: sum`, `value_key: "cost_mills"` |
| **Product** (`prod_xxx`) | "Eloquent Analytics Usage" | Single product for all apps |
| **Price** (`price_xxx`) | Metered price linked to the Meter | `unit_amount_decimal: "0.1"` (0.1 cents = $0.001 per unit), `recurring.interval: month`, `recurring.usage_type: metered` |

**Unit of account: mills** (tenths of a cent, i.e. $0.001). Meter event values are whole numbers representing mills. This gives sub-cent precision for inference costs (e.g. $0.012 = 12 mills) while satisfying Stripe's whole-number requirement for meter values. Credit grants are denominated in cents (Stripe's standard USD unit); $10.00 = 1000 cents = 10,000 mills of usage capacity.

#### 2.3.2 Per-User Setup

When a user first signs in (or first purchases credits), the app provisions their Stripe identity:

1. **Create Stripe Customer** (`POST /v1/customers`) with `email` and `metadata.user_id`
2. **Create Subscription** (`POST /v1/subscriptions`) with one item: the shared metered Price
3. Store `stripe_customer_id` and `stripe_subscription_id` on the `users` row

The subscription is required for Billing Credits to function. It costs $0/month --- the user only pays when credits run out and the metered price generates an invoice (overage protection).

#### 2.3.3 Add Funds Flow

1. User enters a dollar amount on any app's "Add funds" page
2. App computes gross: `amount * (1 + SERVICE_FEE_RATE)`. With 10% fee, $10 deposit = $11 charged.
3. App creates a Stripe Checkout Session in `payment` mode for the gross amount, with `metadata.credit_amount_cents` set to the net amount (1000 for $10) and `metadata.source_app`
4. User completes payment on Stripe Checkout
5. Stripe webhook fires `checkout.session.completed`
6. Webhook handler creates a **Credit Grant** via `POST /v1/billing/credit_grants`:
   - `customer`: the user's `stripe_customer_id`
   - `category`: `paid`
   - `amount.type`: `monetary`
   - `amount.monetary.value`: net amount in cents (e.g. 1000 for $10)
   - `amount.monetary.currency`: `usd`
   - `applicability_config.scope.price_type`: `metered` (applies to all metered prices)
   - `metadata.checkout_session_id`: for idempotency (check before creating to avoid double-grants on webhook replay)

The service fee ($1 in this example) is retained as revenue. The net amount ($10) becomes spendable credit.

#### 2.3.4 Usage Debiting

When a user completes an action (e.g. a certification), the app records usage by sending a **Meter Event**:

```
POST /v1/billing/meter_events
  event_name: "eloquent_usage"
  payload:
    stripe_customer_id: "cus_xxx"
    cost_mills: 12                    // $0.012 = 12 mills
  identifier: "ec-cert-abc123"        // deduplication key (unique per action)
```

At the end of each billing period (monthly), Stripe finalizes an invoice:
- Sums all meter events for the period
- Multiplies by the per-unit price ($0.001/mill) to compute total usage cost
- Applies available Credit Grants (in priority order) to cover the invoice
- If credits fully cover usage, the invoice is $0 and no charge occurs
- If credits are insufficient, the customer's payment method is charged for the overage

#### 2.3.5 Balance Computation

Balance is retrieved via the Stripe API, not computed from database tables:

```
GET /v1/billing/credit_balance_summary
  customer: "cus_xxx"
  filter[type]: applicability_scope
  filter[applicability_scope][price_type]: metered
```

Returns `available_balance.monetary.value` in cents.

**Real-time balance caveat:** Stripe applies credits at invoice finalization (end of billing period), not in real-time. The credit balance summary does not reflect in-flight usage from the current period. To show an accurate "effective balance" in the UI, the app must:

1. Fetch credit balance from Stripe (what's been granted minus what's been invoiced)
2. Fetch current-period usage from Stripe Meter Event Summaries (`GET /v1/billing/meters/:id/event_summaries`)
3. Compute: `effective_balance_cents = credit_balance_cents - (current_period_mills / 10)`

This is handled by the shared `GET /api/balance` endpoint (see Section 6.2).

#### 2.3.6 Service Fee

A percentage charged on top of each deposit. Revenue = service fee minus Stripe's processing fee.

```
User wants to deposit:     $10.00
Service fee (10%):          $1.00
Total charged via Checkout: $11.00
Credit granted:             $10.00 (1000 cents)
Stripe processing fee:     ~$0.62 (2.9% + $0.30 on $11)
Net revenue:               ~$0.38
```

The service fee rate is configurable via `SERVICE_FEE_RATE` environment variable.

### 2.4 x402 Payments (HTTP 402)

Stripe Billing Credits require account creation, authentication, and prepaid deposits. That works for humans but creates friction for AI agents, which need to pay for a single API call without signing up for anything. x402 solves this.

x402 is an open payment protocol (launched by Coinbase, Apache-2.0 licensed) that activates the HTTP 402 status code for programmatic payments. An agent requests a resource, the server responds with 402 and a price, the agent signs a USDC transaction on-chain, retries with payment proof, and the server delivers the response. No accounts, no sessions, no API keys. The entire payment flow happens in-band over HTTP.

Eloquent Apps support x402 as a native payment method alongside Stripe. Agents that have a crypto wallet can pay per-action without ever creating an Eloquent account.

#### 2.4.1 How it works

The payment flow for `POST /api/{action}`:

1. Agent sends a request without authentication or payment headers
2. Server returns `HTTP 402 Payment Required` with a `PAYMENT-REQUIRED` header containing the price, accepted networks, and destination wallet address
3. Agent constructs a USDC payment on-chain (Base mainnet or Solana) and signs it
4. Agent retries the same request with a `PAYMENT-SIGNATURE` header containing the signed payment proof
5. Server verifies the payment via an x402 facilitator, runs the action, and returns the result along with a `PAYMENT-RESPONSE` header confirming settlement

The action runs only after payment verification succeeds. If the action fails after payment, the x402 facilitator handles settlement such that the agent is not charged.

#### 2.4.2 Pricing

Action cost depends on the models used and the input size, but the price must be declared up front in the 402 response (before the action runs). The server estimates the maximum cost based on the model roster and input token count, then quotes that as the x402 price. If the action costs less than quoted, the difference is retained as margin.

The price breakdown in the `PAYMENT-REQUIRED` response:

```
price = max(estimated_max_action_cost + service_fee, minimum_price)
```

Estimated max cost is computed from the number of models, the input's token count, and per-model inference rates. The service fee is the same percentage as Stripe deposits (`SERVICE_FEE_RATE`). A minimum price floor (e.g. $0.01) prevents rounding to zero on very cheap actions.

#### 2.4.3 Integration

The x402 integration uses `@x402/hono`:

```typescript
import { paymentMiddleware, x402ResourceServer } from "@x402/hono"; // or @x402/express
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
```

The x402 middleware is applied to the primary action endpoint and the MCP endpoint. Routes that don't cost money (health check, public result lookup) are not gated. The middleware sits alongside the existing auth middleware; a request that arrives with valid Auth0 credentials and sufficient Stripe balance bypasses x402 entirely. x402 is the fallback for callers without an Eloquent account.

Accepted networks:

| Network | Chain | Token |
|---------|-------|-------|
| `eip155:8453` | Base (mainnet) | USDC |
| `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | Solana (mainnet) | USDC |

The facilitator (Coinbase Developer Platform or self-hosted) handles payment verification and settlement. The facilitator URL is configured via environment variable.

#### 2.4.4 x402 vs Stripe

Both payment methods coexist. The server decides which to use based on the request:

- Request has valid Auth0 session or API key with Stripe balance -> use Stripe, debit via meter event
- Request has no auth but includes `PAYMENT-SIGNATURE` header -> use x402, verify and settle on-chain
- Request has no auth and no payment header -> return 402 with x402 payment terms
- Request has valid auth but insufficient Stripe balance -> return 402 (same as no auth, giving the caller the option to pay via x402 instead of adding Stripe funds)

This means an agent with a crypto wallet can use any Eloquent App without ever creating an account. An agent with an Eloquent account and prepaid Stripe balance can use it without touching crypto. Both work.

#### 2.4.5 Environment variables

```
X402_FACILITATOR_URL       # Facilitator endpoint (e.g. https://x402.org/facilitator)
X402_WALLET_ADDRESS_EVM    # EVM wallet address to receive USDC payments
X402_WALLET_ADDRESS_SVM    # Solana wallet address to receive USDC payments
```

### 2.5 Shared File Storage (Cloudflare R2)

Uploaded files (PDFs, DOCX, etc.) are stored in Cloudflare R2, not in PostgreSQL. The database stores only file metadata; the bytes live in R2.

**Why R2 over PostgreSQL BYTEA:**
- Files up to 20MB would bloat the Neon database (usage-based storage billing)
- R2 has zero egress fees (unique among object stores)
- S3-compatible API --- use any S3 SDK
- Already in the stack (Cloudflare account shared across all apps)
- Separation of concerns: DB for structured data, object store for blobs

**Storage pattern:**
```
Bucket: eloquent-files (single bucket, shared across all apps)
Key:    {app_code}/{input_id}/{filename}
        e.g. ec/550e8400-e29b/report.pdf
```

**Upload flow:**
1. App receives file via multipart upload
2. Validate MIME type and size (20MB max)
3. Extract text content (pdf-parse, mammoth, etc.) for AI evaluation
4. Upload original file bytes to R2 via S3 SDK (`PutObject`)
5. Store metadata in app's input table: `file_name`, `file_size_bytes`, `file_mime_type`, `r2_key`

**Download flow:**
`GET /api/{inputs}/[id]/download` generates a presigned R2 URL or streams directly from R2.

**R2 credentials:** Single set of R2 access keys shared across all apps via env vars.

### 2.6 Shared Observability

All apps integrate the same observability stack. These are configured once per vendor account and provisioned per-app via API.

#### 2.6.1 Error Tracking (Sentry)

Every app includes `@sentry/node`. Sentry projects are created per app via the Sentry API during deployment.

```
POST https://sentry.io/api/0/teams/{org}/{team}/projects/
  name: "eloquentpoll"
  platform: "javascript-node"
```

The response includes the DSN --- inject into `SENTRY_DSN` env var. Sentry captures:
- Unhandled exceptions (server)
- API route errors (especially DIAL failures, Stripe API errors)
- Performance traces (request latency, external API call duration)

Sentry is initialized at server startup.

#### 2.6.2 Log Aggregation (Axiom)

Structured logs flow to Axiom via a log drain. One Axiom dataset per app, created via API:

```
POST https://api.axiom.co/v2/datasets
  name: "eloquentpoll-logs"
```

Attach as a log drain for the hosting platform. All `console.log` / `console.error` calls in route handlers are captured automatically.

#### 2.6.3 Uptime Monitoring (BetterStack)

Each app gets a BetterStack uptime monitor hitting `/api/health`:

```
POST https://uptime.betterstack.com/api/v2/monitors
  url: "https://eloquentcitations.com/api/health"
  check_frequency: 180
```

Alerts to Slack/email on downtime.

#### 2.6.4 Analytics (PostHog)

Product analytics and feature flags via PostHog. One PostHog project per app, created via API:

```
POST https://app.posthog.com/api/projects/
  name: "eloquentpoll.com"
```

The PostHog JS snippet is included in static HTML pages. Tracks page views, custom events (action submitted, funds added), and session recordings.

### 2.7 Email (Resend)

Transactional emails are sent via Resend. Each app's domain is registered with Resend via API; DKIM/SPF records are added to Cloudflare DNS.

**Emails sent by Eloquent Apps:**
- Deposit confirmation ("$10.00 added to your balance")
- Result delivery (optional, if user enables email notifications)
- Low balance warning (when balance drops below a threshold)

**No inbound email in v1.** Mailgun inbound routing (per STACK.md) is available for future agent-facing features but not required for the core app.

**Setup per new domain:**
```
POST https://api.resend.com/domains
  name: "eloquentcitations.com"
```

Response includes DKIM/SPF DNS records --- add to Cloudflare via API in the same deploy script.

### 2.8 Background Jobs (node-cron)

Background tasks use `node-cron` for in-process scheduled jobs. Since Hono apps run as long-lived Node.js processes on the Droplet, in-process cron is reliable and simple.

**Configuration:**
```typescript
import cron from "node-cron";

// Every 5 minutes: reconcile failed meter events
cron.schedule("*/5 * * * *", () => reconcileMeterEvents());
```

**Standard cron jobs for all Eloquent Apps:**

| Job | Schedule | Purpose |
|-----|----------|---------|
| `reconcile-meter-events` | Every 5 min | Find results missing a corresponding Stripe meter event (crash recovery from Section 6.5 step 9 failures) and re-send them |

Apps may define additional cron jobs for domain-specific tasks.

---

## 3. App-Specific Schema

Each app defines its own tables for domain-specific data, prefixed with a short app code (e.g. `ec_` for Eloquent Citations). The app tables reference the shared `users` table via foreign key. Financial data (deposits, usage, balance) lives in Stripe, not in these tables.

### 3.1 Schema Pattern

Every app needs at minimum:

**Input table** --- stores the raw input the user provided
```
{prefix}_inputs (
  id, user_id -> users(id), prompt, options (jsonb), poll_type, model_preset,
  created_at
)
```

**Results table** --- stores the outcome produced by model evaluation
```
{prefix}_results (
  id, result_id (human-readable unique ID), user_id -> users(id),
  input_id -> {prefix}_inputs(id),
  dial_session_id, status,
  outcome (text),                                -- domain-specific result (e.g. winning option, verdict, rating)
  detail (jsonb),                                -- domain-specific structured data (e.g. tally, votes, reasoning)
  total_cost_usd,                                -- cost stored for display; Stripe is source of truth for billing
  meter_event_identifier,                        -- Stripe meter event dedup key, for traceability
  models_requested, models_succeeded, models_failed,
  gather_ms, total_ms,
  created_at
)
```

Apps extend this base pattern with domain-specific columns. For example, EloquentPoll adds `winning_option`, `is_tie`, `tally` (jsonb), and `votes` (jsonb). Eloquent Citations adds `verdict`, `confidence`, and `reasoning`.

### 3.2 Eloquent Citations Example

Input table = `ec_evidence`:
- `source_type` (url | pdf_upload | markdown_upload | text_paste | docx_upload)
- `source_url`, `file_name`, `file_size_bytes`, `file_mime_type`, `r2_key` (Cloudflare R2 object key)
- `source_title`, `source_text`

Results table = `ec_certifications`:
- `certification_id` (format: `EC-YYYY-MM-DD-{hex}`)
- `claim` (user's claim, 10-500 chars)
- `evidence_id` -> `ec_evidence(id)`
- `dial_session_id`, `verdict`, `confidence`, `reasoning`
- `proposer_verdicts` (JSONB array of `{model, verdict, reasoning, keyQuote, latencyMs?, costUsd?}`)
- `total_cost_usd` (stored for display; billing via Stripe Meter Event)
- `meter_event_identifier` (e.g. `ec-EC-2025-01-15-a1b2c3`, for Stripe traceability)

---

## 4. DIAL Integration

> **Note:** Apps may use the full dialai pipeline (proposers + arbiter + consensus) or just the LLM calling infrastructure with custom result aggregation. For example, EloquentPoll uses dialai for model invocation but tallies votes algorithmically instead of using an arbiter (see `POLL_SPEC.md`). Eloquent Citations uses the full proposer + arbiter pattern described below.

Every Eloquent App uses the `dialai` npm package (v1.5+) for multi-model LLM calls. Apps choose how to aggregate model responses: the arbiter/consensus pattern below, algorithmic tallying, or custom domain-specific logic.

### 4.1 Machine Definition

Each app defines a domain-specific `MachineDefinition`. The machine has:
- An `initialState` (e.g. `"pending"`) with a prompt and transitions (the possible outcomes)
- A `goalState` (e.g. `"evaluated"`) representing consensus reached --- must have no transitions

Transitions from the initial state map each possible outcome to the goal state:

```typescript
import type { MachineDefinition } from "dialai";

const machine: MachineDefinition = {
  machineName: "{app}-evaluation",
  initialState: "pending",
  goalState: "evaluated",
  states: {
    pending: {
      prompt: "Evaluate the input and choose the best outcome.",
      transitions: {
        outcome_a: "evaluated",
        outcome_b: "evaluated",
        // ... one transition per possible outcome
      },
    },
    evaluated: {},  // goal state: no transitions
  },
};
```

Domain-specific input (the user's claim, evidence text, etc.) is passed as session metadata (`metaJson`) at session creation and is accessible to all proposer and arbiter strategy functions via `ctx.metaJson`.

### 4.2 Proposer Models

Three LLM-powered proposers evaluate independently. Each is registered once at app startup using `contextFn` + `modelId`:

```typescript
import { registerProposer } from "dialai";

const PROPOSER_MODELS = [
  { id: "claude-proposer",  modelId: "anthropic/claude-sonnet-4-5" },
  { id: "gpt-proposer",     modelId: "openai/gpt-4o" },
  { id: "gemini-proposer",  modelId: "google/gemini-2.0-flash-001" },
];

for (const { id, modelId } of PROPOSER_MODELS) {
  await registerProposer({
    specialistId: id,
    machineName: "{app}-evaluation",
    contextFn: async (ctx) => buildPrompt(ctx),  // domain-specific prompt builder
    modelId,
  });
}
```

dialai calls each model via OpenRouter (using the `OPENROUTER_API_TOKEN` env var) and parses the response into a `ProposerStrategyResult` with `transitionName`, `toState`, `reasoning`, plus cost and usage metrics (`costUSD`, `latencyMsec`, `numInputTokens`, `numOutputTokens`).

The `contextFn` receives a `ProposerContext` containing the session's `metaJson`, `currentState`, `prompt`, available `transitions`, and `history`. It returns a prompt string that instructs the model to choose one transition and explain its reasoning. This is where domain-specific prompt engineering lives.

### 4.3 Prompt Construction

The `contextFn` builds a domain-specific prompt from session metadata and available transitions:

```typescript
function buildPrompt(ctx: ProposerContext): string {
  const { claim, sourceTitle, sourceText, sourceUrl } = ctx.metaJson as DomainInput;

  const transitionList = Object.entries(ctx.transitions)
    .map(([name, target]) => `- "${name}" -> goes to "${target}"`)
    .join("\n");

  return `You are a domain expert. The user provided:
${JSON.stringify({ claim, sourceTitle, sourceUrl })}

Source text:
---
${sourceText}
---

Available actions:
${transitionList}

Choose the best action and explain your reasoning.`;
}
```

The prompt instructs the model to:
1. Read the input carefully
2. Choose exactly one transition from the available options
3. Provide reasoning that cites specific parts of the input
4. Base the response only on the provided input (no outside knowledge)

### 4.4 Consensus Logic (Arbiter)

A custom arbiter implements majority-vote consensus with confidence levels:

```typescript
import { registerArbiter } from "dialai";

await registerArbiter({
  specialistId: "majority-vote-arbiter",
  machineName: "{app}-evaluation",
  strategyFn: async (ctx) => {
    if (ctx.proposals.length === 0) {
      return { consensusReached: false, reasoning: "No proposals received" };
    }

    // Group proposals by transition, pick the majority
    const groups = new Map<string, typeof ctx.proposals>();
    for (const p of ctx.proposals) {
      const arr = groups.get(p.transitionName) || [];
      arr.push(p);
      groups.set(p.transitionName, arr);
    }

    const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    const [winnerTransition, winnerProposals] = sorted[0];
    const winner = winnerProposals[0];

    const total = ctx.proposals.length;
    const agree = winnerProposals.length;
    const confidence = agree === total ? "high" : agree > 1 ? "moderate" : "low";

    return {
      consensusReached: true,
      winningProposalId: winner.proposalId,
      reasoning: `${agree}/${total} agree on "${winnerTransition}" (confidence: ${confidence})`,
    };
  },
});
```

Confidence levels:
- **high** — all proposers agree (3/3, or all surviving if one failed)
- **moderate** — majority agrees (2/3)
- **low** — plurality (1/3, all different)

**Progressive collapse:** As alignment data accumulates (e.g. from optional human review of results), the arbiter can be upgraded to dialai's built-in `alignmentMargin` strategy. High-alignment proposers eventually run autonomously, reducing the number of models needed per action and lowering cost.

### 4.5 Running the Machine

Each action request follows the manual decision cycle:

```typescript
import { createSession, submitProposal, submitArbitration, getSession } from "dialai";

// 1. Create session with domain-specific metadata
const session = await createSession(machine, {
  claim: "...",
  sourceTitle: "...",
  sourceText: "...",
  sourceUrl: "...",
});

// 2. Submit proposals from all registered proposers (in parallel)
await Promise.all(
  PROPOSER_MODELS.map(({ id }) =>
    submitProposal({ sessionId: session.sessionId, specialistId: id })
  )
);

// 3. Arbitrate (evaluates consensus, executes transition if reached)
const result = await submitArbitration({ sessionId: session.sessionId });

// 4. Fetch final session state
const final = await getSession(session.sessionId);
// final.currentState === "evaluated"
// final.history[0].transitionName === winning outcome
// final.history[0].reasoning === arbiter reasoning
```

Specialists (proposers + arbiter) are registered once at app startup in `instrumentation.ts`. Each request only creates a session, submits proposals, and arbitrates. Registration uses try/catch to handle "already exists" gracefully on server restarts.

### 4.6 Cost Tracking

dialai tracks inference costs per proposal automatically. Each `Proposal` includes `costUSD`, `latencyMsec`, `numInputTokens`, and `numOutputTokens` populated from the OpenRouter API response.

Total cost for a session = sum of all `proposal.costUSD` values. The arbiter's `strategyFn` receives all proposals via `ctx.proposals` and can aggregate costs. The app uses the total to:
- Store `total_cost_usd` in the results table (for display)
- Compute `cost_mills = Math.ceil(total_cost_usd * 10000)` for the Stripe Meter Event

### 4.7 Store

dialai's session store uses PostgreSQL:
```typescript
import { createPostgresStore } from "dialai/store-postgres";
import { setStore } from "dialai";
const store = createPostgresStore(process.env.DATABASE_URL!);
setStore(store);
```

This creates dialai's internal tables (`dial_sessions`, `dial_proposals`, `dial_specialists`, etc.) automatically via `runMigrations()` from `dialai/migrations`. Store initialization and specialist registration both happen once in `instrumentation.ts`.

---

## 5. Web Interface

Every Eloquent App has the same three-zone layout.

### 5.1 Marketing / Landing (unauthenticated)

Shown when the user is not signed in. Contains:
- Brand name and tagline (domain-specific, e.g. "Ask a question. Let AI models vote." or "Attest any claim. Permanently.")
- "Sign in" / "Get Started" button (redirects to Auth0 Universal Login)
- "How it works" steps (3-step flow specific to the domain)
- Live feed showing the last 5 public results
- Link to pricing / "Add funds"
- Legal footer (privacy, terms)

### 5.2 Dashboard (authenticated)

Single-page layout:
- **Header**: User email, balance, Add Funds, Sign out
- **Input form**: Domain-specific input (e.g. question + options for polls, claim + evidence for citations)
- **Result display**: Domain-specific result visualization (e.g. tally bars for polls, verdict card for citations)
- **History list**: Last 20 results with summary badge and date

Submit button disabled until input validation passes. Balance and history refresh after each action.

### 5.3 Result Detail Page

`/result/:resultId` (public, shareable)

Full detail view of a single result:
- Input summary (question, claim, etc.)
- Domain-specific result visualization
- Per-model response cards: model name, response, latency
- Timing and model success/failure counts

### 5.4 Add Funds Page

`/pricing` --- user enters a dollar amount to deposit. Shows the service fee and total that will be charged. "Add funds" button calls `POST /api/checkout` with the desired amount, then redirects to Stripe Checkout.

### 5.5 Shared Components

These components are reusable across all Eloquent Apps:

| Component | Purpose |
|-----------|---------|
| `ConfidenceDots` | 3 dots (filled/unfilled) + "(X/3 agree)" |
| `HistoryList` | Scrollable list of past results |
| `LiveFeed` | Polling public feed of recent results |
| `CookieConsent` | vanilla-cookieconsent integration |

App-specific components:
| Component | Purpose |
|-----------|---------|
| Input form | Domain-specific form (e.g. `CertificationForm` for citations) |
| Input tabs | Domain-specific input methods (e.g. `EvidenceTabs` for URL/upload/paste) |
| Result card | Domain-specific result display (e.g. `CertificationCard`) |
| Detail view | Domain-specific detail page (e.g. `CertDetailView`) |

---

## 6. REST API

Every Eloquent App exposes the same API shape. The primary endpoint name changes per app (e.g. `/api/certify`, `/api/review`, `/api/analyze`).

### 6.1 Public Endpoints

```
GET  /api/health                          -> { status: "ok" }
GET  /api/results/:resultId               -> Single result detail (public, shareable, no cost data)
```

### 6.2 Authenticated Endpoints

```
POST /api/{action}                        -> Run the primary action (e.g. /api/poll, /api/certify)
     Request:  domain-specific input (e.g. { prompt, options } for polls, { claim, evidence } for citations)
     Response: domain-specific result + shared fields (models_requested, models_succeeded,
               models_failed, timing, costs)
     Errors:   401 (unauthorized), 400 (invalid input), 402 (insufficient balance)

GET  /api/results/recent                  -> Last 5 results for authenticated user
GET  /api/results                         -> Paginated history (query: limit, offset)
GET  /api/balance                         -> { balance_cents, balance, usage_cents }
POST /api/checkout                        -> { amount_cents } -> { url: stripeCheckoutUrl }
```

### 6.3 Auth Endpoints

```
GET  /api/auth/login                      -> Auth0 login redirect
GET  /api/auth/callback                   -> Auth0 callback (upserts users row)
GET  /api/auth/logout                     -> Auth0 logout
GET  /api/auth/me                         -> Current user profile (from Auth0 session)
POST /api/auth/test-login                 -> E2E test mode only
```

Implemented as Hono route handlers using `openid-client` for the Auth0 OAuth flow.

### 6.4 Webhooks

```
POST /api/webhooks/stripe                 -> Stripe webhook (signature-verified)
     Handles:
       checkout.session.completed        -> Create Credit Grant for the net deposit amount
       billing.credit_grant.created      -> (optional) log for observability
       invoice.paid                      -> (optional) log overage charges
```

### 6.5 Primary Action Endpoint Pattern (`POST /api/{action}`)

```
1.  Authenticate user (getAuthenticatedUser)
2.  Validate input (domain-specific rules)
3.  Check effective balance > 0 (Stripe credit balance minus current-period meter usage)
4.  Run the domain action:
    - Creates dialai session, fans out LLM calls concurrently
    - Aggregates responses (domain-specific: voting tally, consensus, etc.)
5.  Compute total inference cost (cost_mills = Math.ceil(totalCostUsd * 10000))
6.  Store input in {prefix}_inputs, result in {prefix}_results
7.  Send Stripe Meter Event: event_name="eloquent_usage", value=cost_mills,
    identifier="{prefix}-{resultId}" (deduplication key)
8.  Return result to client
```

On failure before step 6, no meter event is sent and no balance is consumed. If step 7 fails (Stripe API error), the result is still stored but the meter event should be retried.

---

## 7. MCP Server

Every Eloquent App exposes an MCP (Model Context Protocol) server so AI assistants can use the app as a tool.

### 7.1 Tools

Each app registers one primary tool, one lookup tool, and a balance tool:

**Primary tool** (domain-specific, e.g. `poll_question`, `certify_claim`):
```json
{
  "name": "{action_name}",
  "description": "Domain-specific action description",
  "inputSchema": {
    "type": "object",
    "properties": {
      // domain-specific input fields
    },
    "required": [/* domain-specific required fields */]
  }
}
```

Calls the same action logic as `POST /api/{action}`. Requires an API key passed as a bearer token.

**Lookup tool** (`get_{result_type}`):
```json
{
  "name": "get_{result_type}",
  "description": "Retrieve a previous result by ID",
  "inputSchema": {
    "type": "object",
    "properties": { "result_id": { "type": "string" } },
    "required": ["result_id"]
  }
}
```

**Balance tool**:
```json
{
  "name": "get_balance",
  "description": "Check remaining account balance",
  "inputSchema": { "type": "object", "properties": {} }
}
```

### 7.2 MCP Transport

Streamable HTTP transport at `/api/mcp`. Authentication via `Authorization: Bearer {API_KEY}` header mapped to a user account.

### 7.3 MCP Server Implementation

The MCP server is a Hono route handler that implements the MCP protocol using `@modelcontextprotocol/sdk`. It:
1. Parses the MCP JSON-RPC request
2. Authenticates via API key -> user lookup
3. Routes to the appropriate tool handler
4. Returns MCP JSON-RPC response

---

## 8. File Structure

```
src/
  index.ts                            # Hono app entry point (server startup, route registration, cron jobs)
  routes/
    auth.ts                           # Auth0 OAuth routes (login, callback, logout, me)
    {action}.ts                       # Primary action endpoint (e.g. poll.ts)
    results.ts                        # List results, recent, single result detail
    balance.ts                        # Account balance (queries Stripe Credit Balance + Meter Summaries)
    checkout.ts                       # Stripe checkout (creates session for credit purchase)
    health.ts                         # Health check
    mcp.ts                            # MCP server endpoint
    webhooks.ts                       # Stripe webhook (signature-verified)
  lib/
    auth.ts                           # Auth0 config + getAuthenticatedUser (shared pattern)
    db.ts                             # Drizzle schema (users + app tables)
    stripe.ts                         # Stripe client init + helpers (createCreditGrant, sendMeterEvent, getEffectiveBalance)
    email.ts                          # Resend client + transactional email templates
    types.ts                          # App-specific TypeScript types
    dial/
      machine.ts                      # App-specific MachineDefinition + contextFn prompt builder
      evaluate.ts                     # Thin wrapper: createSession + submitProposal
      tally.ts                        # Result aggregation (domain-specific)
    {domain}/                         # App-specific input processing (if applicable)
      extract.ts                      # Unified input extraction dispatcher
      [type-specific extractors]      # Per-input-type handlers
  static/
    index.html                        # Landing page (unauthenticated)
    dashboard.html                    # Dashboard (authenticated)
    result.html                       # Result detail page (public, shareable)
    pricing.html                      # Add funds page
    css/
      style.css                       # Shared styles
    js/
      app.js                          # Dashboard client logic
      landing.js                      # Landing page client logic
      result.js                       # Result page client logic
    img/                              # Static images
package.json
tsconfig.json                         # target: ES2022
drizzle.config.ts                     # Drizzle Kit config
```

---

## 9. Tech Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Framework | Hono + @hono/node-server | latest |
| UI | Vanilla HTML/CSS/JS (static files) | - |
| ORM | Drizzle ORM | latest |
| Database | PostgreSQL (Neon) | 16 |
| Auth | Auth0 (openid-client + custom Hono middleware) | latest |
| AI Orchestration | dialai | 1.5+ — proposers for LLM calls; arbiters optional per domain |
| AI Inference | OpenRouter | Multiple models per action |
| Payments & Billing | Stripe Billing Credits + x402 (HTTP 402 / USDC) | latest SDK |
| Email | Resend (transactional) | latest SDK |
| Uptime | BetterStack | API |
| Hosting | DigitalOcean Droplet + Docker Compose | Basic Droplet |
| Background Jobs | node-cron (in-process) | - |
| Module System | ESM (`"type": "module"` in package.json) | - |

### 9.1 Key Technical Constraints

- `tsconfig.json` target must be `ES2022` or higher.
- Stripe client: do not pass `apiVersion` parameter (use SDK default).
- `dialai` is ESM-only. dialai's LLM mode requires `OPENROUTER_API_TOKEN` env var (not `OPENROUTER_API_KEY`).
- Auth0 integration uses `openid-client` with custom Hono middleware. JWT verification via JWKS.
- Static files (HTML/CSS/JS) are served by Hono from `src/static/`.
- Not all apps need every shared service — e.g. file uploads/R2 are only for apps with document input, not for apps with text-only input.

---

## 10. Environment Variables

### 10.1 Required (all apps)

```
# Database
DATABASE_URL                # Shared PostgreSQL connection string

# Auth (Auth0)
AUTH0_SECRET                # Random secret for session encryption
AUTH0_BASE_URL              # This app's public URL (e.g. https://eloquentcitations.com)
AUTH0_ISSUER_BASE_URL       # Auth0 tenant URL (e.g. https://eloquent.us.auth0.com)
AUTH0_CLIENT_ID             # Per-app Auth0 Application client ID (created via API)
AUTH0_CLIENT_SECRET         # Per-app Auth0 Application client secret

# AI
OPENROUTER_API_TOKEN        # Shared OpenRouter token (used by dialai LLM mode)

# Payments (Stripe Billing Credits)
STRIPE_SECRET_KEY           # Shared Stripe secret key
STRIPE_WEBHOOK_SECRET       # Per-app Stripe webhook signing secret
SERVICE_FEE_RATE            # Decimal service fee on deposits (e.g. 0.10 for 10%)
STRIPE_METER_ID             # Shared Stripe Meter ID (mtr_xxx)
STRIPE_PRICE_ID             # Shared Stripe metered Price ID (price_xxx)

# x402 Payments (HTTP 402 / USDC)
X402_FACILITATOR_URL        # Facilitator endpoint (e.g. https://x402.org/facilitator)
X402_WALLET_ADDRESS_EVM     # EVM wallet address to receive USDC payments (Base)
X402_WALLET_ADDRESS_SVM     # Solana wallet address to receive USDC payments

# File Storage (Cloudflare R2)
R2_ACCOUNT_ID               # Cloudflare account ID
R2_ACCESS_KEY_ID            # R2 API access key
R2_SECRET_ACCESS_KEY        # R2 API secret key
R2_BUCKET_NAME              # Shared bucket name (e.g. "eloquent-files")

# Observability
SENTRY_DSN                  # Per-app Sentry DSN (created via API)
POSTHOG_KEY                 # Per-app PostHog project API key (created via API)
POSTHOG_HOST                # PostHog ingest URL (e.g. https://us.i.posthog.com)

# Email
RESEND_API_KEY              # Shared Resend API key

# App
PUBLIC_URL                  # This app's public URL (e.g. https://eloquentpoll.com)
```

### 10.2 App-Specific

Each app may define additional environment variables for its domain logic. These are documented in the app's own README, not here.

### 10.3 Development Only

```
E2E_TEST_MODE=true          # Enables test login bypass (cookie-based auth)
```

---

## 11. Deployment

### 11.1 DigitalOcean Droplet + Docker Compose

Each app deploys as a container in the shared `docker-compose.yml` on a DigitalOcean Droplet, connected to the shared DigitalOcean managed PostgreSQL database.

**Why DigitalOcean:** Predictable monthly cost for a long-lived Node.js process, persistent disk, managed Postgres in the same region, SSH access for direct ops. Caddy in the same compose file handles TLS termination and subdomain routing.

**Why DO managed Postgres:** Per-app schemas with least-privilege roles (`db/bootstrap.sql`). One database, schema isolation, no per-app provisioning fee. See STACK.md for detailed rationale.

### 11.2 Build and Deploy Pipeline

```
1. git push to main
2. SSH to the Droplet, cd /opt/eloquent
3. docker compose pull <service> && docker compose up -d <service>
4. Schema migrations (CREATE TABLE IF NOT EXISTS) run on startup
5. Caddy serves the app with auto-SSL via Let's Encrypt
```

---

## 12. Creating a New Eloquent App

Step-by-step instructions for an AI agent (or human) to create a new Eloquent App.

### 12.1 Define the Domain

Answer these questions:
1. **App name**: What is this app called? (e.g. "Eloquent Contracts")
2. **App code**: Short prefix for tables and IDs (e.g. `ecn` for contracts)
3. **Domain action**: What does the user do? (e.g. "review a contract clause")
4. **Input type**: What does the user provide? (e.g. contract text + clause to review)
5. **Possible outcomes**: What are the possible results? (e.g. enforceable, partially_enforceable, unenforceable, ambiguous, missing_context)
6. **Outcome parameters**: What does each model return alongside its chosen outcome? (e.g. reasoning, relevant_clause)
7. **Prompt**: What system prompt instructs the models? (e.g. "You are a contract analyst...")
8. **Result ID format**: Human-readable ID pattern (e.g. `ECN-YYYY-MM-DD-{hex}`)
9. **Subdomains**: `{tool}.eloquentanalytics.com` and `eloquent{tool}.com`

### 12.2 Scaffold the App

1. Clone the template repository (or copy from an existing Eloquent App)
2. Replace all app-specific references:
   - Table prefix (`ec_` -> `{prefix}_`)
   - Machine name (`machineName`), prompt, transitions (outcomes)
   - API route names (`/api/certify` -> `/api/{action}`)
   - Component names (`CertificationForm` -> `{App}Form`)
   - Result ID format
   - Marketing copy (tagline, "How it works" steps, differentiators)
3. Keep all shared infrastructure unchanged:
   - `users` table (with `auth0_user_id`, `stripe_customer_id`, `stripe_subscription_id`)
   - Auth0 integration (`auth.ts`, `[...auth0]/route.ts`)
   - Stripe Billing Credits integration (`stripe.ts`, checkout route, webhook route, balance route)
   - Same Stripe Meter, Product, and Price (shared across all apps)
   - Cloudflare R2 integration (`r2.ts`, upload/download routes)
   - Resend email integration (`email.ts`)
   - Observability (Sentry, PostHog, Axiom log drain)
   - dialai machine pattern (`dial/machine.ts`, `dial/evaluate.ts`)
   - Shared components (ConfidenceDots, HistoryList, LiveFeed, CookieConsent)

### 12.3 Deploy

All steps below are fully automatable via API (see STACK.md Section 3 for full automation script outline):

1. **Cloudflare** --- Register domain, create zone, add DNS records
2. **Auth0** --- Create Application via Management API -> get `client_id` + `client_secret`
3. **Stripe** --- Create webhook endpoint for the new domain (listen for `checkout.session.completed`)
4. **Sentry** --- Create project via API -> get DSN
5. **PostHog** --- Create project via API -> get project API key
6. **Axiom** --- Create dataset via API -> attach as log drain
7. **BetterStack** --- Create uptime monitor for the new domain
8. **Resend** --- Add sending domain -> add DKIM/SPF records to Cloudflare DNS
9. **DigitalOcean Droplet** --- Add the new service to `docker-compose.yml`, route its subdomain in `Caddyfile`, inject env vars into `/opt/eloquent/.env`, then `docker compose up -d <service>`

Existing users can sign in and spend existing balance immediately --- their Auth0 identity, Stripe Customer, and credit balance carry over automatically. **Zero manual dashboard steps required.**

---

## 13. Reference Implementation: Eloquent Citations

### 13.1 Domain Answers

| Question | Answer |
|----------|--------|
| App name | Eloquent Citations |
| App code / table prefix | `ec` |
| Domain action | Certify whether a source supports a claim |
| Input type | A claim (10-500 chars) + evidence source (URL, PDF, DOCX, Markdown, or pasted text) |
| Possible outcomes | `supports`, `partially_supports`, `contradicts`, `insufficient`, `unrelated` |
| Outcome parameters | `reasoning` (2-4 sentences citing source), `key_quote` (verbatim from source) |
| Prompt | "You are an evidence analyst. A user claims: '...' They cite the following source as evidence: ..." |
| Result ID format | `EC-YYYY-MM-DD-{hex}` |
| Domains | `citations.eloquentanalytics.com`, `eloquentcitations.com` |

### 13.2 Evidence Extraction Pipeline

Citations has a multi-format input pipeline:

| Input Method | Extractor | Key Dependency |
|-------------|-----------|----------------|
| URL | Fetch -> Readability -> Turndown -> Markdown | `@mozilla/readability`, `jsdom`, `turndown` |
| PDF upload | `pdf-parse` (CJS, `require()`) | `pdf-parse` |
| DOCX upload | `mammoth` raw text extraction | `mammoth` |
| Markdown upload | Strip frontmatter + syntax | Built-in |
| Pasted text | Trim + truncate | Built-in |

All extractors produce: `{ title, text, sourceType, sourceUrl?, fileName?, fileSizeBytes?, r2Key?, fileMimeType? }`

Max file size: 20MB. Max extracted text: 100KB. Original files stored in Cloudflare R2; metadata + R2 key stored in Postgres.

### 13.3 API Routes (Citations-Specific)

```
POST /api/certify                         # Submit claim + evidence -> get certification
GET  /api/certifications                  # User's certification history
GET  /api/certifications/recent           # Public: last 5 certifications
GET  /api/certifications/[certificationId] # Single certification detail
POST /api/evidence/upload                 # Upload evidence file (PDF/DOCX/MD/TXT)
GET  /api/evidence/[evidenceId]/download  # Download original evidence file
```

### 13.4 UI (Citations-Specific)

- **CertificationForm**: Textarea for claim (10-500 chars with counter) + EvidenceTabs (Link/Upload/Paste)
- **CertificationCard**: Dark card showing claim, evidence title, outcome, confidence dots, reasoning
- **CertDetailView**: Split view with card left, proposer details right
- **Result path**: `/cert/[certificationId]`

### 13.5 Dialai Machine (Citations-Specific)

**Machine definition** (`src/lib/dial/machine.ts`):

```typescript
import type { MachineDefinition } from "dialai";

export const citationsMachine: MachineDefinition = {
  machineName: "citations-evaluation",
  initialState: "pending",
  goalState: "evaluated",
  states: {
    pending: {
      prompt: "Evaluate whether the cited source supports the user's claim.",
      transitions: {
        supports: "evaluated",
        partially_supports: "evaluated",
        contradicts: "evaluated",
        insufficient: "evaluated",
        unrelated: "evaluated",
      },
    },
    evaluated: {},
  },
};
```

**Proposer context function** (builds the prompt from session metadata):

```typescript
import type { ProposerContext } from "dialai";

export function buildCitationsPrompt(ctx: ProposerContext): string {
  const { claim, sourceTitle, sourceUrl, sourceText } = ctx.metaJson as {
    claim: string;
    sourceTitle: string;
    sourceUrl?: string;
    sourceText: string;
  };

  const transitionList = Object.entries(ctx.transitions)
    .map(([name, target]) => `- "${name}" -> goes to "${target}"`)
    .join("\n");

  return `You are an evidence analyst. A user claims:
"${claim}"

They cite the following source as evidence:
---
Title: ${sourceTitle}
${sourceUrl ? `URL: ${sourceUrl}\n` : ""}
${sourceText}
---

Available actions:
${transitionList}

Read the source carefully. Choose the action that best describes the relationship
between the source and the claim.

Rules:
- Base your response ONLY on what the source text says. Do not use outside knowledge.
- Choose "supports" if the source directly and clearly backs the claim.
- Choose "partially_supports" if the source is relevant and leans toward the claim
  but with caveats, qualifications, or incomplete coverage.
- Choose "contradicts" if the source provides evidence against the claim.
- Choose "insufficient" if the source is topically related but does not contain
  enough information to evaluate the claim.
- Choose "unrelated" if the source has no bearing on the claim.
- Your reasoning must cite specific passages.
- Include the most relevant verbatim quote from the source in your reasoning.`;
}
```

**Specialist registration** (in `instrumentation.ts`, runs once at startup):

```typescript
import { registerProposer, registerArbiter } from "dialai";
import { buildCitationsPrompt } from "./lib/dial/machine";

const PROPOSER_MODELS = [
  { id: "claude-proposer",  modelId: "anthropic/claude-sonnet-4-5" },
  { id: "gpt-proposer",     modelId: "openai/gpt-4o" },
  { id: "gemini-proposer",  modelId: "google/gemini-2.0-flash-001" },
];

for (const { id, modelId } of PROPOSER_MODELS) {
  try {
    await registerProposer({
      specialistId: id,
      machineName: "citations-evaluation",
      contextFn: async (ctx) => buildCitationsPrompt(ctx),
      modelId,
    });
  } catch (e) { /* already registered */ }
}

try {
  await registerArbiter({
    specialistId: "citations-arbiter",
    machineName: "citations-evaluation",
    strategyFn: async (ctx) => { /* majority vote — see Section 4.4 */ },
  });
} catch (e) { /* already registered */ }
```

**Evaluation flow** (`src/lib/dial/evaluate.ts`):

```typescript
import { createSession, submitProposal, submitArbitration, getSession } from "dialai";
import { citationsMachine, PROPOSER_MODELS } from "./machine";

export async function evaluateCitation(input: {
  claim: string;
  sourceTitle: string;
  sourceUrl?: string;
  sourceText: string;
}) {
  const session = await createSession(citationsMachine, input);

  // All 3 models evaluate in parallel
  const proposals = await Promise.all(
    PROPOSER_MODELS.map(({ id }) =>
      submitProposal({ sessionId: session.sessionId, specialistId: id })
    )
  );

  // Arbiter evaluates consensus
  const arbitration = await submitArbitration({ sessionId: session.sessionId });

  // Sum inference costs from all proposals
  const totalCostUsd = proposals.reduce((sum, p) => sum + (p.costUSD ?? 0), 0);

  const final = await getSession(session.sessionId);

  return {
    sessionId: session.sessionId,
    verdict: final.history[0]?.transitionName,
    confidence: parseConfidence(arbitration.reasoning ?? ""),
    reasoning: arbitration.reasoning,
    proposerResults: proposals.map((p) => ({
      model: p.specialistId,
      verdict: p.transitionName,
      reasoning: p.reasoning,
      costUsd: p.costUSD,
      latencyMs: p.latencyMsec,
    })),
    totalCostUsd,
    costMills: Math.ceil(totalCostUsd * 10000),
  };
}
```

---

## 14. Adapting to a New Domain: Worked Example

To create "Eloquent Contracts" (contract clause enforceability review):

### 14.1 Define

```
App name:     Eloquent Contracts
App code:     ecn
Action:       Review a contract clause for enforceability
Input:        Contract text + specific clause to evaluate
Outcomes:     enforceable, partially_enforceable, unenforceable, ambiguous, missing_context
Parameters:   reasoning, relevant_clause (verbatim from contract)
Result ID:    ECN-YYYY-MM-DD-{hex}
```

### 14.2 What Changes

| What | From (Citations) | To (Contracts) |
|------|-------------------|-----------------|
| Table prefix | `ec_` | `ecn_` |
| Input table | `ec_evidence` (claim + source) | `ecn_contracts` (contract_text, clause_text) |
| Results table | `ec_certifications` | `ecn_reviews` |
| API action | `POST /api/certify` | `POST /api/review` |
| API results | `/api/certifications` | `/api/reviews` |
| Result page | `/cert/[id]` | `/review/[id]` |
| Form component | `CertificationForm` | `ContractReviewForm` |
| Card component | `CertificationCard` | `ReviewCard` |
| Machine outcomes | supports/contradicts/... | enforceable/unenforceable/... |
| Prompt | "evidence analyst" | "contract analyst" |
| Tagline | "Attest any claim. Permanently." | "Review any clause. Permanently." |

### 14.3 What Stays the Same

- Shared `users` table (with Auth0 + Stripe IDs)
- Auth0 integration (same tenant, new Application created via API)
- Stripe Billing Credits (same Meter, Price, and credit scope)
- Cloudflare R2 (same bucket, app-prefixed keys)
- Observability stack (Sentry, Axiom, BetterStack, PostHog --- new projects via API)
- Resend email integration
- node-cron jobs (meter event reconciliation)
- dialai integration (same proposer models, arbiter pattern, specialist registration)
- Shared UI components (ConfidenceDots, etc.)
- Cookie consent, layout structure, add-funds page
- Deploy script (same automation, different domain/app name)

---

## 15. Security Model

- **Auth:** Managed by Auth0 --- session tokens, CSRF protection, and social OAuth flows handled by Auth0 SDK. No custom session management code.
- All API endpoints behind auth return 401 if unauthenticated
- Effective balance checked before any cost-incurring action (402 if insufficient)
- **Financial data** lives in Stripe, not in the app database --- no custom financial tables to secure
- Stripe webhooks verified via signature (`stripe.webhooks.constructEvent`)
- Credit grant creation is idempotent (keyed on `checkout_session_id` in metadata) to prevent double-grants on webhook replay
- Meter events use deterministic `identifier` values (e.g. `{app}-{resultId}`) for deduplication
- **Uploaded files** stored in Cloudflare R2 with non-guessable keys (`{app_code}/{uuid}/{filename}`). Download routes verify user ownership before generating presigned URLs.
- File uploads validated by MIME type and size (20MB max)
- No raw SQL: all queries via Drizzle ORM (parameterized)
- HTTPS enforced via Caddy (Let's Encrypt auto-SSL on all subdomains)
- Background cron jobs run in-process via node-cron (no external access to cron endpoints)
- **Error tracking:** Sentry captures all unhandled exceptions. PII scrubbing enabled by default.
- Cookie consent banner required before analytics cookies (PostHog respects consent state)
- Test mode (`E2E_TEST_MODE`) never enabled in production

---

## 16. Cost Structure

Users are debited at cost for inference via Stripe Meter Events. Revenue comes from the service fee on deposits. Stripe manages the ledger; the app never stores financial state.

```
Inference cost per action (3 models, ~2000 token prompt each):
  Claude Sonnet 4.5:  ~$0.006
  GPT-4o:             ~$0.005
  Gemini Flash:       ~$0.001
  Subtotal:           ~$0.012  (12 mills, sent as meter event value)

Revenue per $10.00 deposit (at 10% service fee):
  User pays:          $11.00  (Stripe Checkout)
  Credit granted:     $10.00  (1000 cents via Credit Grant)
  Service fee:        $1.00
  Stripe processing:  ~$0.62  (2.9% + $0.30 on $11.00)
  Stripe Billing:     ~$0.05  (0.5% of metered billing volume)
  Net revenue:        ~$0.33 per $10.00 deposit
```

The service fee rate is the primary revenue lever. At 10%, a user who deposits $10 and runs ~830 actions (at ~$0.012 each) before needing to deposit again generates ~$0.33 in net revenue from that deposit. Stripe Billing adds a 0.5% fee on metered billing volume, which slightly reduces net revenue compared to a custom billing system but eliminates all custom financial infrastructure.

### 16.1 Why Stripe Billing Credits Over Custom Tables

| Concern | Custom `deposits` + `usage_log` tables | Stripe Billing Credits |
|---------|---------------------------------------|----------------------|
| Source of truth | App database (must be kept consistent across multiple apps) | Stripe (single authoritative ledger) |
| Balance computation | Custom SQL across shared tables | `GET /v1/billing/credit_balance_summary` |
| Multi-app balance sharing | All apps must connect to the same DB or replicate tables | All apps use the same Stripe Customer; balance is inherently shared |
| Audit trail | Must build and maintain | Immutable ledger provided by Stripe |
| Double-spend protection | Must implement locking/transactions across apps | Stripe handles at invoice finalization; apps check effective balance pre-action |
| New app onboarding | Must grant DB access to shared financial tables | Just needs `STRIPE_SECRET_KEY` and shared Meter/Price IDs |
| Overage handling | Must build (block action? allow negative balance?) | Stripe charges payment method automatically for overages |
| Refunds | Must build grant/reversal logic | Void or expire Credit Grants; Stripe handles the accounting |
| Cost | $0 (self-managed) | Stripe Billing 0.5% of metered volume (~$0.05 per $10 deposit) |
