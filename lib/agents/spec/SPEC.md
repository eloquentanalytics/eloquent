# Agents Library Specification

Language-neutral specification for the `agents` library in the Eloquent monorepo.
This document describes what the library *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `agents` service owns scheduled JavaScript execution on behalf of
specialists. An agent is a small script that runs on a cron schedule, makes
HTTP calls to gather or move data, and charges a small token cost against its
owner's credit balance on each run. The service is the single source of truth
for:

- What agents exist (definitions: name, script source, cron expression,
  configuration, enabled state).
- When each agent last ran and what happened (run history: timing, console
  output, result, error).
- The at-most-once execution guarantee: no agent runs concurrently with
  itself.

Everything else is someone else's job — identity, billing, and discovery
are delegated to sibling services (§1.2).

It is delivered both as:
1. A standalone HTTP service (its own port, its own database role, its own
   background scheduler).
2. An importable library: other services can call its tool handlers
   directly (in-process) for reads — listing definitions, querying run
   history, reading detail. The scheduler does NOT start when the library
   is imported; it starts only when the service boots as
   `ELOQUENT_SERVICE=agents` (controlled by `AGENTS_SCHEDULER_ENABLED`, which
   defaults to `true` in service mode). An importer gets the stateless
   CRUD and read surface without the execution loop. (Deferred — §12: the
   in-process read-tool handlers are not yet exported; today the
   `./read-tools` package export exposes only utilities.)

### 1.1 Scope

`agents` owns the agent-definition CRUD surface, the cron scheduler, the
sandboxed JavaScript runtime, the `agents` Postgres schema (definitions
and runs), the run-detail and console-log retrieval surface, and
manual-trigger support.

### 1.2 Account integration boundary

The trinity contract governs how the agents service interacts with account:

**In-process reads (SELECT on account tables):** Bearer-token resolution
reads `account.api_keys` and `account.specialists` directly via the
hot-path SELECT grant (same exception as `jobs`,
`lib/jobs/spec/SPEC.md` §1.2). Ownership checks join through
`account.specialists` to resolve `owner_id` for a given `specialist_id`.
No account data is denormalized onto agents-owned tables.

**HTTP writes (delegated to ACCOUNT_BASE_URL):** All mutations to account
state go over HTTP:

| Operation              | Account endpoint                                   | When called                                    |
|------------------------|----------------------------------------------------|------------------------------------------------|
| Provision specialist   | `POST /api/specialists/agent`                      | Agent definition creation (§7.2)               |
| Place hold             | `POST /api/billing/holds`                          | Before each run (§6.2 step 1)                  |
| Settle hold            | `POST /api/billing/holds/:id/settle`               | After run completes (§6.2 step 5)              |
| Release hold           | `POST /api/billing/holds/:id/release`              | On crash recovery (§6.3)                       |
| Disable specialist     | `POST /api/specialists/:id/disable`                | On definition soft-delete (§7.5)               |

If the account service is unreachable for a write, the agents service does
NOT treat this as a budget problem. See §6.2 step 1 for the distinction.

### 1.3 Non-goals

- **Not a general-purpose FaaS.** Fixed, minimal API surface (fetch,
  console, env). Not Lambda, not Workers. If a script needs filesystem
  access, native modules, or GPU, it does not belong here.
- **Not a workflow engine.** No DAGs, no fan-out, no retry chains. One
  script, one schedule, one run. Orchestration is the script's problem.
- **Not a code editor.** The API accepts script source as a string.
- **Not real-time.** Minimum cron granularity is one minute.
- **Not a billing system.** Cost tracking lives in account.

---

## 2. Database ownership

The service owns the `agents` schema in a shared Postgres deployment. The
spec treats the store generically: tables below define a **data shape**, not
DDL. Types are conceptual (`uuid`, `timestamptz`, `bigint`, `jsonb`, `text`).
Constraints name *invariants*; enforcement is the store's affair.

### 2.1 Provisioning (out of scope for this lib, documented for context)

A separate bootstrap step creates the role `agents`, the schema `agents`
owned by that role, and a `search_path`. The role is granted `SELECT` on
`account.api_keys` and `account.specialists` (§1.2). It is granted nothing
else outside its own schema. Provisioning lives in `db/bootstrap.sql`.

### 2.2 Tables owned

All tables live in the `agents` namespace. All `id` columns are generated
server-side at insert. All timestamp columns default to *now* on insert.
Table creation is idempotent.

#### Table: `agent_definitions`

One row per agent. Describes *what* to run, *when* to run it, and *how much*
to reserve per run. Does not store identity or billing data — those live on
the linked `account.specialists` row.

| Column                | Type          | Constraints                                                                                 |
|-----------------------|---------------|---------------------------------------------------------------------------------------------|
| `id`                  | `uuid`        | PRIMARY KEY, default `<server-generated>`                                                   |
| `specialist_id`       | `uuid`        | NOT NULL, UNIQUE — the account specialist this agent acts as                                |
| `name`                | `text`        | NOT NULL — human-readable label                                                             |
| `description`         | `text`        | nullable — what the agent does, in prose                                                    |
| `script`              | `text`        | NOT NULL — the JavaScript source to execute                                                 |
| `cron_expression`     | `text`        | NOT NULL — standard five-field cron (minute hour dom month dow)                             |
| `timezone`            | `text`        | NOT NULL, default `'UTC'` — IANA timezone for cron evaluation                               |
| `timeout_ms`          | `bigint`      | NOT NULL, default `30000` — max wall-clock execution time per run                           |
| `hold_cost_mills`     | `bigint`      | NOT NULL, default `100` — token hold placed before each run (in mills, 0.001 cent)          |
| `env`                 | `jsonb`       | NOT NULL, default `'{}'` — key-value pairs injected into the sandbox as `env` object        |
| `enabled_at`          | `timestamptz` | nullable — when non-null, the scheduler ticks this definition. Null = disabled.             |
| `last_run_at`         | `timestamptz` | nullable — wall-clock of the most recent run start (denormalized for scheduler efficiency)  |
| `next_run_at`         | `timestamptz` | nullable — precomputed next tick (recomputed on enable or after each run)                   |
| `deleted_at`          | `timestamptz` | nullable — soft-delete. Non-null rows are invisible to the scheduler and API.               |
| `created_at`          | `timestamptz` | NOT NULL, default `<now>`                                                                   |
| `updated_at`          | `timestamptz` | NOT NULL, default `<now>` (re-stamped on update)                                            |

**No `owner_id` column.** Ownership is resolved by joining through
`account.specialists` on `specialist_id` to read `owner_id` (§1.2).

**No `memory_limit_bytes` or `fetch_allowlist` columns.** In v1, WASM
memory (64 MB) and SSRF protection (block private IPs) are server-wide
constants. Per-definition overrides are deferred.

**`env` contains third-party credentials** (e.g. an OpenRouter key), not
Eloquent platform secrets. The service's own `ACCOUNT_API_KEY` and
`ELOQUENT_API_KEY` are never injected. Stored as plaintext JSONB in v1;
encryption at rest is a future concern at the database level.

Indexes:

- `definitions_next_run` on `(next_run_at)` WHERE `enabled_at IS NOT NULL
  AND deleted_at IS NULL` — the scheduler hot path.
- `definitions_specialist` UNIQUE on `(specialist_id)`.

**Invariants:**

- `specialist_id` references a row in `account.specialists` with
  `owner_id IS NOT NULL`. Enforced at creation via `account.create_agent`.
- `enabled_at IS NOT NULL` ⇔ the scheduler considers this definition
  active.
- `next_run_at` is recomputed after each run and on enable. Never set
  while disabled.
- `deleted_at IS NOT NULL` makes the row invisible everywhere. Run
  history survives the soft-delete.

#### Table: `agent_runs`

One row per execution attempt. Append-only for the initial insert; the
row is updated exactly once when the run reaches a terminal state.

| Column                | Type          | Constraints                                                                                  |
|-----------------------|---------------|----------------------------------------------------------------------------------------------|
| `id`                  | `uuid`        | PRIMARY KEY, default `<server-generated>`                                                    |
| `definition_id`       | `uuid`        | NOT NULL, FOREIGN KEY → `agent_definitions(id)`                                             |
| `trigger`             | `text`        | NOT NULL, CHECK in `('cron', 'manual')`                                                     |
| `status`              | `text`        | NOT NULL, default `'running'`, CHECK in `('running', 'completed', 'failed', 'skipped')`     |
| `hold_id`             | `uuid`        | nullable — the account hold placed for this run                                             |
| `console_log`         | `jsonb`       | NOT NULL, default `'[]'` — array of `{ts, level, args}` entries captured from the sandbox   |
| `result_json`         | `jsonb`       | nullable — the script's return value (set on `'completed'`)                                 |
| `error_message`       | `text`        | nullable — error message (set on `'failed'`, `'skipped'`)                                   |
| `error_stack`         | `text`        | nullable — stack trace if available                                                         |
| `started_at`          | `timestamptz` | NOT NULL, default `<now>`                                                                   |
| `finished_at`         | `timestamptz` | nullable — set when terminal                                                                |
| `duration_ms`         | `bigint`      | nullable — wall-clock duration (set when terminal)                                          |

**Four statuses, not six.** `'timed_out'` is merged into `'failed'` — a
timeout is a failure, and the cause is already in `error_message`
(`'Execution timed out after <N>ms'`). `'cancelled'` is deferred — with
a 5-minute max timeout, letting the timeout kill a run is sufficient for
v1, and implementing mid-run WASM interrupts is non-trivial.

**`status = 'skipped'`**: the run was never executed. Set when the hold
placement fails (insufficient balance, cap exceeded) or when the account
service is unreachable. `error_message` carries the reason. Skipped runs
do not disable the definition.

**No `owner_id`, `specialist_id`, `hold_cost_mills`, `settled_cost_mills`,
`script_snapshot`, `env_snapshot`, or `script_hash` columns.** Ownership
resolves through `agent_definitions` to `account.specialists`. Cost data
lives in account's hold/settle records, identifiable by `hold_id`. Script
content is on the definition; if per-run versioning is needed, it can be
added later.

Indexes:

- `runs_definition_time` on `(definition_id, started_at DESC)`.
- `runs_status` on `(status)` WHERE `status = 'running'` — crash recovery.

##### 2.2.2 At-most-once unique index

- `runs_one_running_per_definition` — a **unique** partial index on
  `(definition_id) WHERE status = 'running'`. Enforces, at the database
  level, that at most one `'running'` row exists per definition at any
  instant (§6.3 belt-and-braces guard). A concurrent INSERT of a second
  `'running'` row for the same definition raises a unique-violation; the
  caller treats this as "a run is already in flight" (the manual trigger
  returns `409`, the scheduler skips). This index does **not** constrain
  terminal rows — a definition may accumulate any number of
  `'completed' / 'failed' / 'skipped'` rows.

**Invariants:**

- A terminal status (`'completed'`, `'failed'`, `'skipped'`) is never
  followed by another transition.
- `finished_at IS NOT NULL` ⇔ `status` is terminal.
- `result_json IS NOT NULL` ⇒ `status = 'completed'`.
- `error_message IS NOT NULL` ⇒ `status IN ('failed', 'skipped')`.

**No `audit_events` table.** The `complete` service needs a separate audit
table because jobs pass through multiple workers with a complex multi-party
lifecycle (claim, heartbeat, repost, deliver). Agents has a single-party
lifecycle: the scheduler runs the script, done. The `agent_runs` table IS
the audit trail — each row records who triggered it, what happened, the
console output, and the timing. Definition state changes are visible from
`created_at`, `updated_at`, `deleted_at`, and `enabled_at` on the
definition row. If regulatory or enterprise audit requirements emerge, a
separate audit table can be added without changing existing schema.

---

## 3. Environment configuration

| Variable                   | Required | Default         | Purpose                                                                                   |
|----------------------------|----------|-----------------|-------------------------------------------------------------------------------------------|
| `DATABASE_URL`             | yes      | —               | Postgres connection (`agents` role).                                                      |
| `ACCOUNT_BASE_URL`         | yes      | —               | Origin of the account service for delegated writes (§1.2) and OIDC login redirect.       |
| `ACCOUNT_API_KEY`          | yes      | —               | Bearer token for `AccountClient` (§4.5).                                                  |
| `ELOQUENT_API_KEY`         | yes      | —               | Master key for admin routes and service-to-service callers.                               |
| `AUTH0_DOMAIN`             | yes      | —               | Auth0 tenant domain (e.g. `eloquent.us.auth0.com`).                                       |
| `AUTH0_CLIENT_ID`          | yes      | —               | Auth0 application client ID.                                                              |
| `AUTH0_CLIENT_SECRET`      | yes      | —               | Auth0 application client secret.                                                          |
| `AUTH0_SECRET`             | yes      | —               | iron-webcrypto seal secret for `eq_agents_session` cookies.                               |
| `ACCOUNT_INTERNAL_SECRET`  | no       | unset           | HMAC layer for gated account writes (§4.5). Without it, hold/settle/disable 502.         |
| `APP_BASE_URL`             | no       | `http://localhost:3000` | Public origin (used in surfaces config and User-Agent header).               |
| `AGENTS_SCHEDULER_ENABLED` | no       | `true`          | Set to `false` to disable the cron scheduler.                                             |
| `PORT`                     | no       | `3000`          | HTTP listen port.                                                                         |
| `NODE_ENV`                 | no       | `development`   | Production mode gates logging format and SSRF protection.                                 |
| `AXIOM_TOKEN`, `AXIOM_DATASET` | no  | unset           | Optional log shipper.                                                                     |

**Hardcoded constants (not env vars in v1):**

| Constant                  | Value       | Purpose                                                  |
|---------------------------|-------------|----------------------------------------------------------|
| `SCHEDULER_TICK_MS`       | `15000`     | Scheduler check interval.                                |
| `MAX_TIMEOUT_MS`          | `300000`    | Hard ceiling on per-run timeout (5 minutes).             |
| `WASM_MEMORY_LIMIT`       | `67108864`  | WASM linear memory cap (64 MB), server-wide.             |
| `MAX_CONSOLE_LOG_ENTRIES` | `1000`      | Per-run cap on console log entries.                      |
| `DEFAULT_TIMEOUT_MS`      | `30000`     | Default per-run timeout for new definitions.             |
| `DEFAULT_HOLD_COST_MILLS` | `100`       | Default hold amount per run.                             |

These are promoted to env vars only when operator tuning is concretely
needed.

---

## 4. Authentication

Auth is delegated to `eloquentsurfaces/auth` (`lib/surfaces/spec/auth.md`).
Agents adopts the module per the adoption map (auth.md §8, agents row).

### 4.1 Bearer-key validation

`createKeyValidator` from `eloquentsurfaces/auth` with `schema: "account"` and
`masterKey: ELOQUENT_API_KEY`. One validator instance is shared by the API
middleware and the web gate.

Deliberate behavior changes from auth.md §9:

1. **Service keys validate.** The old INNER JOIN dropped service keys
   (`specialist_id IS NULL`); the LEFT JOIN accepts them.
2. **Auth failures are opaque.** All failures collapse to one 401 body —
   no reason leakage.
3. **Non-`eqk-` tokens rejected without a DB query.**
4. **`last_used_at` updated.** `onValidKey` wires to
   `accountClient.touchLastUsed(keyHash)` (§4.5).
5. **`isMaster` added.** The `AuthResult` carried in `c.get("eqAuth")` now
   includes `isMaster: true` for the master key. Routes read auth via
   `getAuth(c)` from `eloquentsurfaces/auth`.

### 4.2 Authorization

Ownership is resolved from `getAuth(c)`: `auth.isOwner` is `true` when
`owner_id IS NULL` (specialist) or when using the master key.

`auth.isOwner` is **necessary but not sufficient** for any route that
targets a specific agent by `:id`. The boolean only proves the caller is
*an* owner — not the owner of *this* agent. Every per-agent route must
additionally verify **tenancy**: the agent's `specialist_id` maps to an
`account.specialists` row whose `owner_id` equals the caller's
`auth.specialistId`.

**Tenancy check (per-agent routes).** Resolve the agent's owner by joining
`account.specialists s ON s.id = d.specialist_id` and reading `s.owner_id`.
The request is authorized only when one of:

1. `auth.isMaster` — the master key bypasses the tenancy check entirely
   (cross-tenant administration is the master key's purpose).
2. `auth.isOwner && s.owner_id === auth.specialistId` — the caller owns
   this agent (an owner specialist has `owner_id IS NULL` itself and owns
   agents whose `s.owner_id` is its own id).
3. `auth.specialistId === d.specialist_id` — the caller *is* the agent's
   own specialist (the read-only self-access path for detail / run views).

Any other principal — including an authenticated owner from a **different**
account — fails the check. Failures return **`404 Not Found`**, never
`403`: a cross-tenant caller must not be able to distinguish "agent exists
but you can't see it" from "agent does not exist". Leaking existence by
status code is itself the vulnerability.

Implementation note: fold the tenancy join into the definition lookup so a
non-owning caller and a non-existent `:id` are indistinguishable — both
yield zero rows and the same `404`. The master path skips the `owner_id`
predicate.

- **Create** (`POST /api/agents`): requires `isOwner`. Agents cannot create
  other agents. No `:id` — no tenancy check (the new agent is bound to the
  caller as owner).
- **List** (`GET /api/agents`): requires `isOwner`. Results are scoped to
  the caller's owned agents by the `s.owner_id = auth.specialistId` join —
  cross-tenant agents are never returned.
- **Read** (`GET /api/agents/:id`, `GET .../runs`, `GET .../runs/:runId`):
  requires the tenancy check above — owner of this agent, the agent's own
  specialist, or master.
- **Update / delete** (`PATCH`, `DELETE`): requires `isOwner` **and** the
  tenancy check (owner of this agent, or master). The agent's own
  specialist may not update or delete itself.
- **Trigger** (`POST .../trigger`): requires `isOwner` **and** the tenancy
  check (owner of this agent, or master).
- **Admin** (`/api/admin/*`): requires master key (`auth.isMaster`).

### 4.3 Context key

The single context key is `eqAuth` (set by `createAuthMiddleware`).
`getAuth(c)` is the only sanctioned accessor. Legacy per-service keys
(`specialistId`, `isOwner` — set via `c.set(…)`) are retired at adoption.

### 4.4 OIDC login and sealed sessions

`createOidcAuth` from `eloquentsurfaces/auth` with:

- `cookieName: "eq_agents_session"`
- `defaultRedirect: "/app/"`
- `secureCookies: NODE_ENV === "production"`

**`onVerifiedIdentity`** — SELECT-or-redirect rule: query
`account.specialists WHERE auth0_user_id = $sub AND owner_id IS NULL AND
disabled_at IS NULL`; miss → `{ redirect: accountBaseUrl + "/api/auth/login" }`.
Never provisions specialists (agents has SELECT-only on that table).

**`onSessionCreated`** — `autoWhitelistOwner` fire-and-forget (surfaces
hook) on the caller's IP, same as models. Failure never fails login.

The `eq_agents_session` cookie is iron-webcrypto sealed (AES-256-CBC +
HMAC-SHA256, TTL 7 days, `; Secure` in production). Two Set-Cookie
headers survive (append semantics enforced by the module).

### 4.5 Account writes via shared AccountClient

`new AccountClient({ baseUrl, apiKey, internalSecret?, logger })` from
`eloquentsurfaces/auth`. The HMAC layer (`internalSecret`) is optional at
construction; gated methods throw `AccountClientError(0, "internal secret
not configured")` synchronously when it is absent. Call sites catch
`AccountClientError` and return 502.

Method mapping from the old local client:

| Old method signature | New method call |
|---|---|
| `placeHold({ specialistId, costMills, identifier, ttlSeconds })` | `createHold({ specialistId, costMills, identifier, ttlSeconds })` |
| `settleHold({ holdId, identifier, finalCostMills? })` | `settleHold(holdId, { identifier, finalCostMills? })` |
| `releaseHold({ holdId })` | `releaseHold(holdId)` |
| `createAgent({ ownerId, label })` | `createAgentSpecialist({ ownerId, label })` |
| `disableSpecialist({ specialistId })` | `disableSpecialist(specialistId)` |

Old methods returned discriminated unions (`{ placed: true }` / `{ placed:
false, reason }`). New methods throw `AccountClientError` on non-2xx.
All call sites (`routes/agents.ts`, `routes/runs.ts`, `lib/scheduler.ts`,
`app.ts`, `service.ts`) catch `AccountClientError` and preserve observable
failure behavior.

### 4.6 Web gate

`createWebGate` from `eloquentsurfaces/auth` with the same validator
instance as the API middleware. Gated paths: `/`, `/app`, `/app/`.
The master key and service keys are accepted at the gate (unified with
API auth — auth.md §9 change 6).

### 4.7 Principal bridging

`principalFromAuth(c)` from `eloquentsurfaces/auth` replaces the anonymous
stub in `web/mount.ts`. `surface_activation` events now carry `user_id`.

### 4.8 Deleted files (at adoption)

`middleware/auth.ts`, `middleware/web-gate.ts`, `routes/auth.ts`,
`lib/session.ts`, `lib/account-client.ts`.

### 4.9 Deliberate behavior changes (auth.md §9)

1. Service keys validate (LEFT JOIN).
2. Auth failures collapse to one 401 body.
3. Non-`eqk-` tokens rejected without a DB query.
4. `last_used_at` updated (within debounce).
5. `isMaster` in auth context.
6. Web gate accepts master key.
8. Auth paths log via structured logger, not `console.error`.

---

## 5. Sandbox runtime

Agent scripts execute inside a QuickJS JavaScript engine compiled to
WebAssembly. The WASM boundary is the security perimeter: sandboxed code
has zero implicit access to the host process, the filesystem, the network,
or environment variables. Every capability is explicitly injected.

### 5.1 Runtime environment

The sandbox provides:

| API               | Description                                                                                     |
|-------------------|-------------------------------------------------------------------------------------------------|
| `fetch(url, init)`| HTTP client. Routed through the host's `fetch` via a bridge (§5.2).                            |
| `console.log/warn/error/info/debug` | Captured into the run's `console_log` array. Not routed to the host's stdout. |
| `env`             | Read-only object populated from the definition's `env` column.                                  |
| `setTimeout`      | Capped at 10 concurrent timers.                                                                 |
| `JSON`            | Standard JSON parsing and serialization.                                                        |
| `URL`, `URLSearchParams` | Standard URL manipulation.                                                               |
| `TextEncoder`, `TextDecoder` | Standard encoding/decoding.                                                           |
| `atob`, `btoa`    | Base64 encoding/decoding.                                                                       |
| `crypto.randomUUID` | Random UUID generation.                                                                       |

The sandbox does **not** provide: `require`, `import`, `process`, `Buffer`,
`fs`, `path`, `child_process`, `net`, `eval` of dynamically fetched code,
`XMLHttpRequest`, or `WebSocket`.

### 5.2 Fetch bridge

The `fetch` injected into the sandbox is not the host's `fetch`. It is a
controlled bridge that:

1. **SSRF protection.** Rejects requests to private/internal IP ranges
   (RFC 1918, link-local, loopback) unless `NODE_ENV=development`. The
   check is applied to **every IP a hostname resolves to**, not just the
   literal hostname string, and is re-applied to **every redirect hop**.
2. Enforces a per-request timeout of `min(10_000, timeout_ms)` ms — the
   per-request budget is the run's full `timeout_ms`, not a per-call
   remaining slice. The sandbox's `executionTimeout` (= `timeout_ms`, the
   wall-clock row below) bounds the overall run, so a late fetch cannot
   extend the run past the wall-clock budget.
3. Adds a `User-Agent: EloquentAgent/<definition-id>` header (not
   overridable by the script).
4. Executes the request via the host's native `fetch`.
5. Returns `{ status, statusText, headers (plain object), body (string), encoding ("utf-8" | "base64") }`.
   Text responses (`text/*`, `application/json`, `application/xml`,
   `application/javascript`, and `+json`/`+xml` suffixes) set
   `encoding: "utf-8"` and `body` is the decoded string. All other
   content-types (images, PDFs, octet-stream, audio, video, etc.) set
   `encoding: "base64"` and `body` is the base64-encoded content.

The fetch bridge does **not** forward cookies, inject platform credentials,
or follow redirects beyond 20.

#### 5.2.1 SSRF protection — closed bypass vectors

A literal-hostname regex is insufficient: an attacker controls the URL
string, the DNS records the hostname resolves to, and any redirect the
target server issues. The bridge therefore closes all of the following,
unless `NODE_ENV=development`:

- **Canonical IP normalization.** Before range-matching, an IP literal is
  normalized to canonical form. This catches non-dotted-decimal IPv4
  encodings — decimal (`2130706433` = `127.0.0.1`), hex (`0x7f000001`),
  and octal (`017700000001`) — and IPv4-mapped IPv6 addresses
  (`::ffff:127.0.0.1`, `::ffff:10.0.0.1`), each of which is unwrapped to
  its embedded IPv4 form and re-checked.
- **Full unique-local IPv6 coverage.** The unique-local block is
  `fc00::/7`, i.e. the first byte is `fc` **or** `fd`. Both halves are
  rejected (the prior regex matched only `fd00::`–`fdff::`).
- **DNS rebinding.** Before connecting, the hostname is resolved
  (`dns.lookup`, all addresses). If **any** resolved address falls in a
  private/internal range, the request is rejected. A public hostname that
  resolves to a private address is blocked. This defeats DNS-rebinding
  attacks where the literal host looks public.
- **Redirect chains.** The underlying `fetch` is invoked with
  `redirect: "manual"`. On a 3xx response the `Location` header is parsed
  as the next URL, and the full SSRF check (including DNS resolution) is
  run against that target before the bridge follows it. This repeats for
  each hop, up to **5** redirects; a hop that resolves to a private
  address is rejected, and exceeding the hop limit is an error.

### 5.3 Script contract

A conformant agent script is a JavaScript source string. The runtime
wraps it in an async IIFE and awaits the result:

```js
export default await (async () => {
  // user script here
})()
```

The return value is serialized to JSON and stored as `result_json`. If the
script throws, the error is caught, its message and stack are stored, and
the run transitions to `'failed'`. Scripts should be ES2023-compatible.

### 5.4 Resource limits

| Limit                 | Source                   | Enforcement                                                |
|-----------------------|--------------------------|------------------------------------------------------------|
| Wall-clock timeout    | `definition.timeout_ms`  | `AbortSignal.timeout()` on the sandbox evaluation          |
| WASM memory           | `WASM_MEMORY_LIMIT` (64 MB) | Set at sandbox instantiation; WASM traps on overflow    |
| Console log entries   | `MAX_CONSOLE_LOG_ENTRIES` (1000) | Excess entries dropped with a warning              |

A run that exceeds its timeout or memory limit transitions to `'failed'`
with a descriptive `error_message`. The WASM instance is disposed; the
host process is not affected.

---

## 6. Scheduling and execution

### 6.1 Scheduler loop

A single in-process background loop runs every 15 seconds. On each tick:

1. Query `agent_definitions` for rows where `enabled_at IS NOT NULL`,
   `deleted_at IS NULL`, and `next_run_at <= now()`.
2. For each due definition, attempt to acquire the in-process mutex for
   that definition's `id`.
3. If the mutex is already held, skip this tick for that definition.
4. If acquired, execute the run (§6.2).

The scheduler does not persist its own state. On restart, `next_run_at`
ensures no definition runs ahead of schedule.

### 6.2 Run lifecycle

```
  ┌──────────────┐
  │  place hold  │ → skipped (if hold fails or account unreachable)
  └──────┬───────┘
         │ hold acquired
         ▼
  ┌──────────────┐
  │   running    │
  └──────┬───────┘
         │
    ┌────┴────┐
    │         │
  script    script
  returns   throws/times out
    │         │
    ▼         ▼
completed   failed
    │         │
    └────┬────┘
         ▼
  ┌──────────────┐
  │ settle hold  │
  └──────────────┘
```

For a single run:

1. **Hold.** Call `account.place_hold` over HTTP (§1.2) with:
   - `actorSpecialistId` = the definition's `specialist_id`
   - `costMills` = the definition's `hold_cost_mills`
   - `identifier` = `'agent-run-<run_id>'`
   - `ttlSeconds` = `Math.ceil((timeout_ms + 30_000) / 1000)`

   **If the hold fails** (insufficient balance, cap exceeded): insert an
   `agent_runs` row with `status = 'skipped'` and `error_message`
   describing the reason. Release the mutex. Do not execute the script.
   **Do not disable the definition** — budget exhaustion is transient.

   **If account is unreachable** (network error, 5xx): insert a
   `'skipped'` run with `error_message = 'Account service unreachable'`.
   Release the mutex. The scheduler retries on the next tick.

2. **Insert run row.** Insert into `agent_runs` with `status = 'running'`
   and `hold_id` from step 1.

3. **Execute.** Instantiate a QuickJS sandbox with:
   - `executionTimeout` = `timeout_ms`
   - `memoryLimit` = `WASM_MEMORY_LIMIT`
   - `allowFetch = true`, `fetchAdapter` = the controlled bridge (§5.2)
   - `console` override appending to an in-memory log array
   - `env` = the definition's `env` column

   Evaluate the script. Await the result.

4. **Terminal transition.** Update the run to `'completed'` (with
   `result_json`) or `'failed'` (with `error_message`, `error_stack`).
   Set `finished_at` and `duration_ms`. Write the captured `console_log`.

5. **Settle.** Call `account.settle_hold` over HTTP with `holdId` and
   `eventIdentifier = 'agent-run-<run_id>'`. Omit `finalCostMills` to
   let account default to the full hold amount. If the settle fails
   (account unreachable), log the failure — the hold's TTL causes
   natural expiry.

6. **Advance schedule.** Recompute `next_run_at` and set `last_run_at`.

7. **Release mutex.**

### 6.3 At-most-once guarantee

Enforced at three levels:

- **In-process mutex** (primary): a single per-definition lock shared by
  the cron scheduler and the manual trigger (§6.4). Held for the duration
  of the run. The scheduler skips definitions whose lock is held; the
  trigger returns `409` when the lock is held.
- **Database unique guard** (belt-and-braces): a unique partial index on
  `agent_runs(definition_id) WHERE status = 'running'` (§2.2.2). At most
  one `'running'` row can exist per definition at any instant. Both the
  scheduler and the trigger rely on the `'running'` INSERT succeeding; a
  unique-violation means another inserter beat this one to it — the loser
  releases its mutex and aborts (the trigger returns `409`). This catches
  any race the in-process mutex cannot (e.g. a future multi-instance
  deployment, or two code paths that both think they hold the lock).
- **Database guard** (crash recovery): on process boot, the service
  queries `agent_runs WHERE status = 'running'`, transitions them to
  `'failed'` with `error_message = 'Process restart during execution'`,
  and releases their holds via `account.release_hold`.

Multi-instance deployment is NOT supported in v1. If needed later,
`SELECT ... FOR UPDATE SKIP LOCKED` on the definition row would replace
the in-process mutex; the unique partial index already holds across
instances.

### 6.4 Manual trigger

`POST /api/agents/:id/trigger` **enqueues** a run with `trigger = 'manual'`
and returns immediately. Enqueue means: the request thread places the hold,
inserts the `'running'` row, then **fires the sandbox execution as a
fire-and-forget background task** (it does NOT await the script) and returns
`202` while the run is still in flight. The execution background task owns
the rest of the §6.2 lifecycle — terminal transition, settle, release mutex.
The HTTP response is never blocked on the script (which may run up to the
5-minute timeout ceiling).

The manual lifecycle is the §6.2 lifecycle with two differences:

1. It does **not** advance `next_run_at` (manual runs are off-schedule).
2. It **does** set `last_run_at` to the run's start time once the run
   reaches a terminal state (so "last ran" reflects manual runs too).

**Shared at-most-once mutex.** The manual trigger and the cron scheduler
share the *same* in-process `MutexSet` instance (§6.3). The trigger acquires
the per-definition mutex before inserting the running row; the cron tick
acquires the same lock. This closes the time-of-check/time-of-use window
where a manual trigger and a cron tick could each observe "no running row"
and both insert. The acquisition order on the trigger path is:

1. Resolve the definition (tenancy join, §4.2). Cross-tenant / missing →
   `404`.
2. Query `agent_runs` for any `status = 'running'` row for this definition.
   If found → `409` (a run is already in flight).
3. `tryAcquire` the shared mutex for this definition id. If already held
   (e.g. the cron tick is mid-run, or a concurrent trigger won the race) →
   `409`.
4. Pre-generate the `run_id` (so the hold identifier `agent-run-<run_id>`
   is stable).
5. Place the hold (§6.2 step 1).
   - **Hold fails** (insufficient balance, cap exceeded) or **account
     unreachable**: insert a `'skipped'` `agent_runs` row, **release the
     mutex**, and return `200` with the skipped shape (§7.7). The script
     never runs.
6. Insert the `'running'` `agent_runs` row (§6.2 step 2). The unique partial
   index (§2.2.2) makes this INSERT the database-level at-most-once guard:
   if a concurrent inserter already created a `'running'` row for this
   definition, the INSERT raises a unique-violation, the mutex is released,
   and the trigger returns `409`.
7. Fire the sandbox execution as a background task (do NOT await). Return
   `202` `{ run_id, status: "running" }` immediately.
8. The background task: execute the script, write the terminal transition
   (§6.2 step 4), settle the hold (§6.2 step 5), set `last_run_at`, then
   **release the mutex** (§6.2 step 7). It never advances `next_run_at`.

Crash recovery (§6.3) covers a manual run whose process dies mid-flight:
the `'running'` row is transitioned to `'failed'` on the next boot exactly
as for a cron run.

---

## 7. HTTP surface

All routes are under `/api`. Responses are JSON. Errors are
`{"error": "<message>"}`.

| Code  | Meaning                                                                       |
|-------|-------------------------------------------------------------------------------|
| `200` | Success.                                                                      |
| `201` | Created.                                                                      |
| `204` | Success, no body.                                                             |
| `400` | Validation failure.                                                           |
| `401` | Auth failure.                                                                 |
| `403` | Not permitted.                                                                |
| `404` | Not found (or not permitted to see).                                          |
| `409` | Precondition failed (e.g. agent already running).                             |
| `422` | Semantically rejected (e.g. invalid cron expression).                         |

### Read tools

The routes in this group observe state and have no side effects. Their
backing functions are read tools: sibling services may import them and
call them in-process against the shared Postgres — cross-schema grants
are SELECT-only, so the database itself enforces read-only access.
Route numbering is preserved from the pre-reorganization layout so
existing cross-references remain valid.

### 7.1 `GET /health`

Unauthenticated. Returns `{ status, service, db, timestamp }`.

### 7.3 `GET /api/agents` — list

Auth: owner. Returns definitions whose `specialist_id` maps to an
`account.specialists` row owned by the caller. Only `deleted_at IS NULL`.

Query: `enabled` (bool), `limit` (default 50, max 100), `before` (cursor).

### 7.4 `GET /api/agents/:id` — detail

Auth: owner of this agent, the agent's own specialist, or master (§4.2
tenancy check). A cross-tenant owner gets `404`. Returns the full
definition including `env` (values masked unless caller is owner) and a
computed `status` (`"enabled"`, `"running"`, `"disabled"`) plus the most
recent `last_run` summary: `{ id, status, started_at, finished_at,
duration_ms }` for the most recent `agent_runs` row ordered by
`started_at DESC`, or `null` when no runs exist yet.

### 7.8 `GET /api/agents/:id/runs` — run history

Auth: owner of this agent, the agent's own specialist, or master (§4.2
tenancy check). A cross-tenant owner gets `404`.

Query: `status` (optional), `limit` (default 25, max 100), `before`
(cursor on `started_at`).

### 7.9 `GET /api/agents/:id/runs/:runId` — run detail

Auth: owner of this agent, the agent's own specialist, or master (§4.2
tenancy check). A cross-tenant owner gets `404`. Returns the full run
including `console_log`, `result_json`, `error_message`, `error_stack`.

### Mutate tools

The routes in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 7.2 `POST /api/agents` — create

Auth: owner. Body:

```json
{
  "name": "Daily metrics sync",
  "description": "Pulls metrics from the warehouse and posts a summary",
  "script": "const res = await fetch('https://api.example.com/metrics');\nreturn await res.json();",
  "cron_expression": "0 9 * * *",
  "timezone": "America/New_York",
  "timeout_ms": 15000,
  "hold_cost_mills": 50,
  "env": { "OPENROUTER_KEY": "sk-or-..." },
  "enabled": true
}
```

Required: `name`, `script`, `cron_expression`. All others optional with
defaults.

Behavior:

1. Validate `cron_expression` (five-field). Reject `422` on parse failure.
2. Validate `timezone` (IANA). Reject `422` on unknown.
3. Clamp `timeout_ms` to `[1000, MAX_TIMEOUT_MS]`.
4. Call `account.create_agent` over HTTP with
   `{ owner_id: <caller>, label: <name> }`.
5. Insert the definition with the returned `specialist_id`.
6. If `enabled`, set `enabled_at = <now>` and compute `next_run_at`.
7. Return `201`.

### 7.5 `PATCH /api/agents/:id` — update

Auth: owner of this agent, or master (§4.2 tenancy check). A cross-tenant
owner gets `404`; the agent's own specialist may not update itself. Body:
any subset of mutable fields (`name`, `description`,
`script`, `cron_expression`, `timezone`, `timeout_ms`, `hold_cost_mills`,
`env`, `enabled`). Same validation as §7.2.

`enabled: true` sets `enabled_at = <now>` and computes `next_run_at`.
`enabled: false` clears `enabled_at`. If `cron_expression` or `timezone`
changes on an enabled definition, `next_run_at` is recomputed.

Returns `200` with the updated definition.

### 7.6 `DELETE /api/agents/:id` — soft-delete

Auth: owner of this agent, or master (§4.2 tenancy check). A cross-tenant
owner gets `404`. If a run is in flight, returns `409`.

1. Set `deleted_at = <now>` and `enabled_at = NULL`.
2. Call `account.disable_specialist` over HTTP for the agent's
   `specialist_id`.
3. Return `204`.

### 7.7 `POST /api/agents/:id/trigger` — manual run

Auth: owner of this agent, or master (§4.2 tenancy check). A cross-tenant
owner gets `404`.

**Enqueue semantics (§6.4).** The handler places the hold, inserts the
`'running'` row, fires the sandbox execution as a background task, and
returns immediately — it does **not** block on the script. The `202`
response means "accepted and now running", not "finished".

Responses:

- **`202`** `{ run_id, status: "running" }` — the run was enqueued and is
  executing in the background. The run reaches a terminal state
  asynchronously; poll §7.8 / §7.9 for the outcome.
- **`200`** `{ run_id, status: "skipped", error }` — the hold could not be
  placed (insufficient balance, cap exceeded) or the account service was
  unreachable. A `'skipped'` `agent_runs` row is recorded with
  `error_message = error`; the script never runs. This is a successful
  *request* that produced a skipped *run*, so the status is `200`, not an
  error code.
- **`409`** `{ error }` — a run is already in flight for this definition,
  detected by the running-row check, the shared mutex (§6.4 step 3), or a
  unique-violation on the `'running'` INSERT (§2.2.2).
- **`404`** `{ error }` — definition not found, or cross-tenant (§4.2).
- **`403`** `{ error }` — caller is not an owner.


---

## 8. Backend tool catalog

One tool per API route, same auth and semantics. The catalog is derived
from §7 — it is not independently specified. Tools are auto-registered
with `lib/surfaces` via the backend's handler map, grouped by access
pattern:

> **Status (deferred — §12):** the backend handler map is currently
> registered empty (`EMPTY_BACKEND` in `web/mount.ts`), so the tools
> below are NOT yet auto-registered as a `lib/surfaces` tool surface,
> and the read backing functions are not yet exported for in-process
> import — the `./read-tools` package export currently exposes only
> cron/timezone/IP utilities and the health route. The catalog below
> specifies the intended surface.

### 8.1 Read tools

Read tools observe state and have no side effects; sibling services may
import the backing functions and call them in-process against the shared
Postgres (cross-schema grants are SELECT-only, so the database enforces
read-only access).

`list_agents`, `get_agent`, `list_runs`, `get_run`.

### 8.2 Mutate tools

Mutate tools effect state and are only legitimately reachable through
this service's HTTP boundary (auth, audit); anything outside the
container — including sibling services — must call them over HTTP, never
by import.

`create_agent`, `update_agent`, `delete_agent`, `trigger_agent`.

---

## 9. Surfaces (delegated to `eloquentsurfaces`)

Mirror of `lib/account/spec/SPEC.md` §10. The service registers
`builtinSurfaces` from `eloquentsurfaces`, supplies a `ServiceProfile`
(§10) and two prebuilt distributions (`web/agent`, `web/human`).

| Face  | Path                | How it's mounted                                     |
|-------|---------------------|------------------------------------------------------|
| agent | `GET /`             | `eloquentsurfaces` distribution mechanism            |
| API   | `GET /api/*`        | Hono route handlers (§7)                             |
| human | `GET /app`, `/app/*`| `@hono/node-server/serve-static`                     |

Web auth gate is identical to `lib/account/spec/SPEC.md` §13.5: OAuth for
browsers, Bearer bypass for automation. Discovery endpoints and static
assets are public.

---

## 10. ServiceProfile

```ts
const agentsServiceProfile: ServiceProfile = {
  coreClaim: "Scheduled JavaScript agents with sandboxed execution",
  tagline: "Cron-triggered scripts that call APIs on your behalf, metered against your credit balance.",
  summary:
    "Define small JavaScript programs that run on a schedule. Each agent " +
    "executes in a QuickJS-in-WASM sandbox with controlled fetch access, " +
    "at-most-once execution guarantees, and automatic budget metering " +
    "against the owner's Eloquent account balance.",
  useWhen: [
    "You need a recurring task that calls an HTTP API on a schedule.",
    "You want lightweight automation without provisioning infrastructure.",
    "You need execution logs and budget tracking for scheduled scripts.",
  ],
  doNotUseWhen: [
    "You need sub-minute scheduling (use a webhook consumer instead).",
    "You need filesystem, native modules, or a full Node.js environment.",
    "You need multi-step workflows with conditional branching.",
    "You need real-time event-driven execution.",
  ],
  inputs: [
    "JavaScript source code (ES2023).",
    "A cron expression (five-field, with timezone).",
    "Optional: environment variables, timeout, hold cost.",
  ],
  outputs: [
    "Per-run result (JSON), console logs, timing.",
    "Run history with filtering and pagination.",
  ],
  decisionRule:
    "Choose this service when you need a scheduled script that makes HTTP " +
    "calls and you want execution, logging, and billing handled for you.",
  endpoint: "POST /api/agents",
};
```

---

## 11. Web surfaces

Two browser-reachable interfaces, split by path. Design authority lives
in `./web-agent.md` and `./web-human.md` respectively. Both follow the
conventions from `lib/account/spec/web-agent.md` and
`lib/account/spec/web-human.md` (no build step, no framework, semantic
HTML, accessible, plain ESM + inline CSS).

- **Agent console** at `GET /`: agent list, agent detail, run detail with
  console output. Spec: `./web-agent.md`.
- **Human dashboard** at `GET /app/`: same data, human design system,
  Strategy 2 hybrid steering. Spec: `./web-human.md`.

---

## 12. Implementation status

Core implementation is complete and deployed. The auth layer has been
adopted from `eloquentsurfaces/auth` (trinity-frozen as of this commit).

Implemented and frozen:

1. Database schema (`agent_definitions`, `agent_runs`).
2. ServiceModule (`lib/agents/src/service.ts`).
3. API routes (CRUD, run history, trigger) — `src/routes/agents.ts`, `src/routes/runs.ts`.
4. Sandbox runtime (QuickJS-in-WASM, fetch bridge) — `src/lib/sandbox.ts`, `src/lib/fetch-bridge.ts`.
   - **§5.4 / §6.2 step 3 enforcement note:** `memoryLimit: WASM_MEMORY_LIMIT` must be
     passed to `runSandboxed`. A prior implementation omitted this option, leaving the
     64 MB cap unenforced. The fix is a one-liner in `sandbox.ts`; the constant
     `WASM_MEMORY_LIMIT` was always exported from `config.ts` but unused at the call site.
5. Scheduler (cron evaluator, at-most-once loop) — `src/lib/scheduler.ts`.
6. Account integration via shared `AccountClient` from `eloquentsurfaces/auth`.
7. Auth adoption: `eloquentsurfaces/auth` (bearer middleware, OIDC, web gate, AccountClient).

Not yet implemented (deferred):

- Web surfaces (agent console, human dashboard) — `web/agent`, `web/human` distributions.
- Docker/Caddy config (`ELOQUENT_SERVICE=agents`, `agents.eloquentanalytics.com`).
- Admin routes (`/api/admin/*`) requiring master key.
- Backend tool catalog (§8) and the in-process read-tool import surface
  (§1, §8.1) — `web/mount.ts` registers `EMPTY_BACKEND`, so no §8 tools are
  auto-registered with `lib/surfaces`, and the `./read-tools` export
  exposes only utilities (cron, IP, health), not the `list_agents` /
  `get_agent` / `list_runs` / `get_run` backing functions.

---

## 13. References

- `lib/account/spec/SPEC.md` — identity, API keys, billing, holds,
  specialist hierarchy.
- `lib/jobs/spec/SPEC.md` — bearer-resolution pattern, three-face
  mount pattern.
- `lib/surfaces/spec/SPEC.md` — surface registration, `ServiceProfile`,
  distribution mechanism.
- `lib/surfaces/spec/auth.md` — platform auth module (cross-cutting);
  §8 agents row; §9 deliberate behavior changes.
- `lib/models/spec/SPEC.md` — worked example of the auth adoption (same
  SELECT-or-redirect OIDC rule, same AccountClient migration).
- `dev/SERVICE_ACTIVATION.md` — `ServiceModule` contract, three-face
  routing.
- `dev/MONOREPO_SPEC.md` — monorepo architecture, database scoping.
- `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md` — agent-facing web design.
- `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` — human-facing web design.
- `db/bootstrap.sql` — schema provisioning, role grants.
- `@sebastianwessel/quickjs` — QuickJS-in-WASM runtime.
