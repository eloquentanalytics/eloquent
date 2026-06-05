# Agent Orchestration Implementation Plan

This plan covers the migration from the current `complete` service, which acts as an OpenAI-compatible facade backed by LiteLLM, to a provider-agnostic orchestration architecture with a new `agents` service, account-owned funding, and registry-owned provider metadata.

The goal is to move provider execution out of `complete` without breaking current callers. `complete` should keep the public OpenAI-compatible surface, bridge sync callers to async execution, and return either a finished OpenAI-shaped result or a temporary retry response. `agents` should own durable execution, provider calls, retries, usage telemetry, and budget reservation. `account` should remain the identity and funding boundary. The model metadata boundary should use the existing repository term `registry`, not `register`.

## Current State

`complete` currently owns too much of the execution path. `lib/complete/src/handler.ts` validates model capabilities, transforms requests, applies synthetic search, and dispatches directly to LiteLLM using `litellmBaseUrl` and `litellmApiKey`. `lib/complete/src/main.ts` loads model profiles from LiteLLM, builds the in-memory `ModelRegistry`, mounts `/v1/models`, and starts the optional Redis queue worker. The queue worker also calls `handleChatCompletion`, so async jobs still execute inside `complete`.

`account` is already the right place for specialists, API keys, roles, Stripe customers, credit grants, balance checks, and meter events. The current schema has `specialists`, `api_keys`, and `processed_events`. Polls and complete read account keys directly for hot auth, while polls delegates account writes over HTTP.

`polls` already uses the desired sibling-service pattern. It calls `complete` through `/v1/queue/chat/completions` and `/v1/queue/status/:id`, fetches model metadata from `complete` `/v1/models`, reads account keys directly for auth, and uses account HTTP endpoints for billing and specialist mutations.

The deployment model is one image with service activation by `ELOQUENT_SERVICE`. Docker activation exists in `docker/entrypoint.sh`. The root `src/main.ts` activation model described in `dev/SERVICE_ACTIVATION.md` is not fully present yet, so new services must update the Docker entrypoint immediately and the root activation path when it lands.

## Target Shape

The target architecture has four clear ownership boundaries.

`complete` remains the public completion facade. It validates incoming OpenAI-compatible requests, resolves the target agent or model, creates or attaches to an async run, long-polls briefly, and returns either a standard OpenAI-shaped result or a temporary retry response with a run ID.

`agents` owns execution. It stores agent definitions and completion runs, leases work to workers, calls providers, records attempts, persists results, and handles reservation, commit, and release of budget.

`account` owns identity and money. Parent specialist accounts use Stripe-backed balances. Child agent specialist accounts are normal specialist accounts with normal API keys, plus an account relationship marker pointing at the parent. Child budgets are internal ledger balances. Child budgets are not tracked in Stripe.

`registry` owns provider and model metadata. It maps Eloquent model IDs to provider model IDs, stores capabilities and pricing, and owns OpenRouter routing preferences such as `provider.order`, `allow_fallbacks`, `require_parameters`, `sort`, `max_price`, `data_collection`, `preferred_max_latency`, and `preferred_min_throughput`.

## Command Semantics

The word `complete` is overloaded in this repo. In product language, a `complete` command means "pick one" from the proposed outputs. In service language, `complete` is also the public completion facade. The implementation should avoid phrases like "complete response" when it means "finished result" or "terminal run result".

The orchestration system should support two command types with the same run machinery:

- `complete`: execute the target agent or model and return the selected output. For poll-style workflows, this is the "pick one" command.
- `synthesize`: execute like `complete`, then add a second synthesis path. The synthesis path uses a rotating set of high-quality models that were not in the proposal-producing set. Those models read the proposals and produce a synthesized result.

`synthesize` should not be a separate provider path in `complete`. It should be represented as a command type in `agents`, with durable parent and child runs. The first path gathers or receives proposals. The second path creates one or more synthesis runs against registry-selected synthesis models. The final run result includes the proposal outputs, synthesis model IDs, and the synthesized answer.

The registry should own the synthesis model pool. It needs tags or profiles for `synthesis_eligible`, quality tier, diversity constraints, cost ceilings, and exclusion rules. The key exclusion rule is that synthesis models must not overlap with the models that produced the proposals for that run.

## Delivery Principles

Keep compatibility first. Existing `polls` calls to `complete` queue endpoints should keep working until `polls` is deliberately migrated.

Avoid provider leakage. No OpenRouter client, OpenRouter token, OpenRouter model slug, or OpenRouter routing object should be imported into `complete` request handlers.

Use existing patterns. New services should use Hono, service-local `schema.ts`, service-local route modules, Postgres schema ownership, account-backed API key auth, and the existing service activation model.

Make money movement idempotent. Every allocation, reservation, commit, release, meter event, and provider attempt needs a durable idempotency key.

Persist run state before side effects. Create the run before enqueueing work. Persist the reservation key before reserving. Persist provider attempt metadata before calling the provider.

## Phase 1

Phase 1 isolates `complete` from provider execution while preserving current behavior.

### Complete Work

Add a provider-neutral execution interface inside `lib/complete`.

Suggested files:

- `lib/complete/src/execution/types.ts`
- `lib/complete/src/execution/litellm-executor.ts`
- `lib/complete/src/execution/run-client.ts`
- `lib/complete/src/execution/long-poll.ts`

The first implementation can still call LiteLLM. The important change is that `handleChatCompletion` stops constructing the LiteLLM URL directly. It should call an executor interface that accepts the transformed request and returns an OpenAI-shaped response or a provider-neutral error.

Create a run-shaped response path in `complete`.

Required behavior:

- Accept `Idempotency-Key`.
- Generate a stable request hash from normalized request input.
- Return an existing run if the idempotency key and hash match.
- Return `409` if the idempotency key exists with a different hash.
- Long-poll for a configurable wait budget.
- Return `200` when complete.
- Return `202` with `Retry-After`, `run_id`, and `status_url` when pending.

For Phase 1, this can be implemented against the existing Redis queue or an in-process adapter. The public compatibility constraint is stronger than the internal shape.

Keep existing queue endpoints.

`/v1/queue/chat/completions` and `/v1/queue/status/:id` should remain unchanged for current `polls` clients. Internally, the queue worker can be refactored to use the new executor interface.

### Registry Work

Create a provider-neutral registry client interface in `complete`.

Suggested files:

- `lib/complete/src/registry/client.ts`
- `lib/complete/src/registry/types.ts`
- `lib/complete/src/registry/litellm-source.ts`

The initial source can still be LiteLLM `/model/info`. The public type should not expose LiteLLM-specific names to request handlers. Keep `/v1/models` compatible for `polls`.

### Tests

Add or update tests for:

- `handleChatCompletion` dispatching through the executor interface.
- Existing LiteLLM request shape staying unchanged under the LiteLLM executor.
- `Idempotency-Key` replay and conflict handling.
- Long-poll success and timeout behavior.
- Existing queue route behavior.
- `/v1/models` compatibility.

### Phase 1 Exit Criteria

`complete` still behaves the same for current callers, but provider dispatch is behind an interface and run-shaped long-poll behavior exists. A future executor can call `agents` without rewriting request handlers.

## Phase 2

Phase 2 introduces `lib/agents` and routes selected execution through it.

### Agents Service Skeleton

Create `lib/agents` with the same local service shape as `account`.

Suggested structure:

- `lib/agents/package.json`
- `lib/agents/tsconfig.json`
- `lib/agents/src/index.ts`
- `lib/agents/src/service.ts`
- `lib/agents/src/app.ts`
- `lib/agents/src/config.ts`
- `lib/agents/src/schema.ts`
- `lib/agents/src/routes/agents.ts`
- `lib/agents/src/routes/runs.ts`
- `lib/agents/src/routes/internal.ts`
- `lib/agents/src/lib/account-client.ts`
- `lib/agents/src/lib/account-reads.ts`
- `lib/agents/src/lib/registry-client.ts`
- `lib/agents/src/lib/openrouter-client.ts`
- `lib/agents/src/worker.ts`

Add a new `agents` Postgres schema and role to `db/bootstrap.sql`. The role should own `agents` and read `account` and registry tables. Other services should read `agents` only where needed.

Update deployment wiring:

- Add `agents` to `docker/entrypoint.sh`.
- Add an `agents` container to `docker-compose.yml`.
- Add `agents.eloquentanalytics.com` routing to `Caddyfile` if it needs public or internal HTTP access.
- Add `AGENTS_BASE_URL`, `AGENTS_API_KEY`, `ACCOUNT_BASE_URL`, `ACCOUNT_API_KEY`, `REGISTRY_BASE_URL` or registry DB config as needed.

### Agents Data Model

Create tables in the `agents` schema:

- `agents`
- `agent_model_configs`
- `completion_runs`
- `run_attempts`
- `run_events`
- `idempotency_keys`

`agents` rows should include `owner_specialist_id`, `child_specialist_id`, `name`, `agent_type`, `status`, timestamps, and optional metadata.

`agent_model_configs` should store `registry_model_id`, `provider_id`, OpenRouter model slug, provider routing profile ID or JSON snapshot, and request parameter defaults.

`completion_runs` should store agent ID, caller specialist ID, child specialist ID, command type, parent run ID, idempotency key, request hash, request JSON, status, result JSON, error JSON, lease fields, timestamps, and expiration.

`run_attempts` should store attempt number, provider, provider request ID, reservation ID, idempotency key, status, usage JSON, estimated cost, actual cost, latency, and error JSON.

For `synthesize`, the parent run should carry `command_type = "synthesize"`. Proposal-producing runs and synthesis runs can be child runs linked by `parent_run_id`, or they can be steps under the same run if the first implementation keeps a simpler table shape. The durable record must preserve the proposal model IDs so the synthesis model selector can exclude them.

### Agents API

Expose authenticated owner routes:

- `POST /api/agents`
- `GET /api/agents`
- `GET /api/agents/:id`
- `PATCH /api/agents/:id`
- `POST /api/agents/:id/keys`
- `DELETE /api/agents/:id/keys/:keyId`
- `GET /api/agents/:id/runs`

Expose run routes:

- `POST /api/agents/:id/runs`
- `GET /api/runs/:runId`
- `POST /api/runs/:runId/cancel`
- `POST /api/agents/:id/synthesize`

Expose internal service routes:

- `POST /internal/runs`
- `GET /internal/runs/:runId`
- `POST /internal/runs/:runId/cancel`
- `POST /internal/work/lease`
- `POST /internal/work/:runId/heartbeat`

The internal routes are for `complete` and workers. They require service authentication and should carry the original caller specialist ID for authorization decisions.

The `synthesize` endpoint can be an explicit convenience route, but internally it should create the same run record as `POST /api/agents/:id/runs` with `command_type = "synthesize"`.

### Account Integration

Add account APIs that let `agents` create child agent specialist accounts through account, not by writing account tables directly.

Required account additions:

- Create child agent specialist.
- List children for a parent.
- Allocate budget from parent to child.
- Get parent or child balance.
- Reserve child budget.
- Commit child reservation.
- Release child reservation.
- Revoke child keys.

Child agent account creation should create a normal `specialists` row and an API key, then mark it as a child of the parent. The marker can be columns on `specialists` or a new relationship table. A relationship table is cleaner if the account model grows beyond parent-child.

Suggested account tables:

- `specialist_relationships`
- `ledger_entries`
- `budget_reservations`
- `idempotency_keys`

The account service should own all writes to these tables.

### OpenRouter Execution

The first agent executor is `fixed_openrouter_model`.

Execution steps:

1. Lease a pending run.
2. Resolve the agent and model config.
3. Ask account to reserve child budget using a persisted reservation idempotency key.
4. Resolve the OpenRouter model slug and routing preferences from registry.
5. Persist a `run_attempts` row before the provider call.
6. Call OpenRouter `/api/v1/chat/completions`.
7. Persist raw provider status, usage, latency, and normalized OpenAI response.
8. Commit actual usage cost or release the reservation.
9. Mark the run terminal or schedule retry.

OpenRouter request construction belongs in `agents`, not `complete`.

### Complete Integration

Add an `AgentsRunClient` implementation to `complete`.

When a request identifies an agent, `complete` should:

- Authenticate the caller.
- Validate the request against registry metadata.
- Create or attach to a run through `agents`.
- Long-poll `agents` status.
- Transform the finished result into the existing OpenAI response shape.
- Return pending retry response if the wait budget expires.

Plain model requests can continue to use the Phase 1 LiteLLM executor until migration is complete.

### Tests

Add tests for:

- Agent creation creates or references a child specialist.
- Agent owner can list and view agents.
- Non-owner cannot view or fund agents.
- `complete` creates a run through `agents`.
- `agents` executes a fixed OpenRouter model using mocked fetch.
- Budget reserve, commit, and release are called in the right order.
- Worker lease recovery requeues stale runs.
- OpenRouter `429` and `5xx` retry.
- OpenRouter `402` releases reservation and marks provider funding failure.

### Phase 2 Exit Criteria

At least one agent can be created, funded with child internal budget, invoked through `complete`, executed through OpenRouter by `agents`, and returned to the caller as an OpenAI-shaped response. Existing `polls` queue usage remains compatible.

## Phase 3

Phase 3 makes registry ownership explicit and hardens the money and run systems.

### Registry Boundary

Promote the current model registry concern into a durable boundary.

Two acceptable implementation options exist:

1. Keep registry as a DB-backed module imported by `complete` and `agents`.
2. Create `lib/registry` as a service with read APIs and admin write APIs.

The module option is faster. The service option is cleaner once external admin tooling or independent deployment is needed. The data model should support both.

Suggested registry tables:

- `models`
- `providers`
- `model_provider_mappings`
- `model_capabilities`
- `model_prices`
- `provider_routing_profiles`
- `provider_credentials`
- `model_lifecycle_events`

Request handlers should fetch a model profile by Eloquent model ID and receive a provider-neutral shape. Provider-specific fields should stay nested under provider config and should only be used by provider adapters in `agents`.

### Account Ledger Hardening

Make the account ledger auditable and idempotent.

Ledger entry types:

- `parent_credit`
- `parent_meter_debit`
- `child_allocation_credit`
- `parent_allocation_debit`
- `reservation_hold`
- `reservation_commit`
- `reservation_release`
- `admin_adjustment`

Reservation rules:

- Reservations require idempotency keys.
- Reservations have TTL.
- Commits reference reservation IDs.
- Releases reference reservation IDs.
- Duplicate commit or release returns the original result.
- Expired reservations are released by a reconciliation job.

Parent aggregate usage should be metered to Stripe with idempotent meter events. Child budgets remain internal.

### Generic Agents

After fixed OpenRouter agents work, add generic agent support.

Generic agents need:

- Durable steps.
- Tool call attempts.
- Step-level idempotency keys.
- Pause and resume states.
- Human or external wait states.
- Run event inspection.

Do not add these before fixed-model completion runs are stable.

### Observability

Use the existing request ID and logging conventions.

Track:

- `run_id`
- `agent_id`
- `owner_specialist_id`
- `child_specialist_id`
- `provider`
- `registry_model_id`
- `attempt_no`
- `reservation_id`
- latency
- prompt tokens
- completion tokens
- total cost
- retry reason
- final status

Add operator endpoints for run inspection. Avoid exposing raw prompts to broad admin views by default.

### Phase 3 Exit Criteria

Provider metadata is no longer sourced from LiteLLM at runtime for new agent paths. Child ledger accounting is auditable. Stale runs and stale reservations recover automatically. Generic agent groundwork exists without changing `complete`.

## API Sketch

Create an agent:

```http
POST /api/agents
Authorization: Bearer eqk-parent
Content-Type: application/json
```

```json
{
  "name": "summarizer",
  "type": "fixed_openrouter_model",
  "model_id": "openrouter::openrouter::anthropic::claude-sonnet-4-6",
  "initial_budget_cents": 500,
  "provider_routing_profile_id": "low-latency"
}
```

Response:

```json
{
  "agent_id": "agt_123",
  "owner_specialist_id": "parent_uuid",
  "child_specialist_id": "child_uuid",
  "status": "active",
  "api_key": "eqk-...",
  "api_key_warning": "Store this key securely. It will not be shown again."
}
```

Allocate child budget:

```http
POST /api/agents/agt_123/budget/allocations
Idempotency-Key: alloc-parent-child-001
```

```json
{
  "amount_cents": 1000,
  "description": "Initial production budget"
}
```

Completion through `complete`:

```http
POST /v1/chat/completions
Authorization: Bearer eqk-parent
Idempotency-Key: run-001
Content-Type: application/json
```

```json
{
  "agent_id": "agt_123",
  "model": "agent:agt_123",
  "messages": [
    { "role": "user", "content": "Summarize this contract." }
  ],
  "max_tokens": 500
}
```

Synthesis through `complete`:

```http
POST /v1/chat/completions
Authorization: Bearer eqk-parent
Idempotency-Key: synth-001
Content-Type: application/json
```

```json
{
  "agent_id": "agt_123",
  "model": "agent:agt_123",
  "command": "synthesize",
  "messages": [
    { "role": "user", "content": "Compare these proposals and produce the best answer." }
  ],
  "proposals": [
    {
      "model_id": "openrouter::openrouter::meta::llama-3.3-70b-instruct",
      "content": "Proposal A"
    },
    {
      "model_id": "openrouter::openrouter::qwen::qwen3-coder",
      "content": "Proposal B"
    }
  ],
  "synthesis": {
    "strategy": "rotating_good_models",
    "exclude_proposal_models": true,
    "max_models": 3,
    "max_budget_cents": 50
  }
}
```

Pending response:

```json
{
  "id": "run_123",
  "object": "chat.completion.pending",
  "created": 1791022800,
  "status": "pending",
  "retry_after_ms": 1000,
  "status_url": "/v1/runs/run_123"
}
```

Run status:

```http
GET /v1/runs/run_123
Authorization: Bearer eqk-parent
```

## Failure Handling

OpenRouter `429` should mark the attempt retriable and schedule exponential backoff with jitter. Keep the reservation if the retry window is short and the TTL allows it. Release and re-reserve if the retry will exceed the reservation TTL.

OpenRouter `402` should mark the attempt as provider funding failure, release the child reservation, and alert operators. It is not the same as child budget exhaustion.

Provider `5xx` should retry with bounded attempts and a retry budget. Store every attempt.

Budget reservation failure should return a `402` to `complete`, then to the caller in an OpenAI-compatible error envelope.

Duplicate idempotency keys should replay the existing result if the request hash matches and reject with `409` if the hash differs.

Worker crashes should be recovered by lease expiry. Recovery should not duplicate provider calls unless the attempt is safe to retry or its provider idempotency key is reused.

Agent key revocation should block direct calls made as the child agent. Parent owners can still inspect and administer the agent unless the parent account is disabled.

Parent account depletion should block new child allocations. Already allocated child budget can continue to be spent unless product policy says parent depletion freezes children.

## Security And Permissions

Parent owners can create agents, view agents, fund child accounts, revoke child keys, invoke owned agents, and inspect run history.

Child agent keys can invoke only the child agent's allowed operations and spend only child budget.

Service keys can call internal endpoints but must carry original caller context when performing user-scoped actions.

Admins can view and manage all agents, ledger entries, registry metadata, and provider routing profiles.

Registry writes should be admin-only in the first version.

## Deployment Checklist

Add the `agents` schema and role to `db/bootstrap.sql`.

Add `agents` to `docker/entrypoint.sh`.

Add an `agents` service to `docker-compose.yml` and pass `AGENTS_DATABASE_URL`, `ACCOUNT_BASE_URL`, `ACCOUNT_API_KEY`, `OPENROUTER_API_KEY`, and registry config.

Update `Caddyfile` if `agents` has a public or private subdomain.

Add `AGENTS_BASE_URL` and `AGENTS_API_KEY` to `complete`.

Add account service env vars for ledger behavior, reservation TTL, and meter reconciliation if needed.

Document local development commands in `README.md` once the service exists.

## Review Questions

Should agent identity be expressed as explicit `agent_id`, `model: agent:<id>`, or both during migration?

Should `synthesize` be represented only as `command: "synthesize"` on `/v1/chat/completions`, or should it also have a first-class `/v1/synthesize` route for non-OpenAI callers?

Should synthesis require proposal payloads from the caller, or can it reference prior proposal run IDs?

Should child specialist relationship live directly on `account.specialists` or in `account.specialist_relationships`?

Should allocated child budget remain spendable if the parent has no remaining Stripe balance?

Should `registry` become a standalone service in Phase 3, or stay a DB-backed module until external administration exists?

What is the initial long-poll wait budget for `complete`? A practical starting point is 2 seconds for API clients and a configurable max of 8 seconds.

Do direct child agent API keys have permission to call `complete`, or should parent-owned keys be required for all public completion calls?

## Suggested Work Breakdown

First PR:

- Add `complete` executor abstraction.
- Move LiteLLM dispatch into `litellm-executor`.
- Add long-poll helper and idempotency tests.
- Preserve queue behavior.

Second PR:

- Add account child relationship and ledger tables.
- Add child creation and budget allocation endpoints.
- Add reservation, commit, and release endpoints.

Third PR:

- Add `lib/agents` skeleton, schema, and agent CRUD.
- Add fixed OpenRouter executor with mocked tests.
- Add worker lease and run status APIs.

Fourth PR:

- Connect `complete` to `agents` for explicit `agent_id` requests.
- Add end-to-end integration tests with mocked OpenRouter and account.
- Keep plain model requests on the old path.

Fifth PR:

- Add `command_type` support for `complete` and `synthesize`.
- Add registry-driven synthesis model selection with proposal-model exclusion.
- Add synthesis run tests and API examples.

Sixth PR:

- Move registry data into durable tables or `lib/registry`.
- Make `agents` consume registry-owned OpenRouter mappings and routing profiles.
- Remove new-path dependency on LiteLLM metadata.

Seventh PR:

- Add stale reservation reconciliation, stale run recovery, admin run inspection, and production observability fields.
- Update deployment docs and remove obsolete LiteLLM assumptions from new-path docs.
