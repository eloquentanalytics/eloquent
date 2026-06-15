# Tail Service Specification

Language-neutral specification for the `tail` service in the Eloquent monorepo.
This document describes what the service *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `tail` service gives the operator a real-time view of the platform's logs.
You connect over WebSocket, SSE, or plain HTTP streaming and get a flow of
structured log entries that you can filter by service, severity, text pattern,
and structured fields. It reads from **systemd journald** on the host — the
sole log destination for all Eloquent containers — and normalizes entries into
a common JSON format.

The service owns:

- **A streaming read head on journald** — following the host journal,
  filtering by container name to isolate Eloquent services.
- **Filter evaluation** — matching inbound log lines against caller-supplied
  predicates before forwarding them over the connection.
- **Connection management** — tracking who is connected, enforcing the
  whitelist, and cleaning up stale connections.
- **A whitelist of authorized token hashes** in Postgres — the operator
  controls exactly who can see logs.
- **An audit log** of connections — who connected, when, what filters they
  applied, when they disconnected.

### 1.1 What it is NOT

- **Not a log archive.** Tail reads the live journal stream (and optionally
  replays recent history via `--since`). It does not store logs long-term.
  Journald on the droplet is the durable store; retention is governed by
  `/etc/systemd/journald.conf`.
- **Not a log forwarder.** It does not push logs to external systems. It
  is a pull interface for humans and agents watching the platform.
- **Not a metrics system.** No aggregation, no counters, no dashboards.
  Raw log lines, filtered and streamed.

### 1.2 Why this exists

The Eloquent platform runs on a single DigitalOcean Droplet as Docker
Compose containers behind Caddy. Today, watching logs requires SSH access
to the Droplet and running `journalctl -f CONTAINER_NAME=eloquent-complete-1 ...`.
Tail replaces that with an authenticated HTTP endpoint so the operator can
watch logs from a browser, a CLI tool, or an agent script without SSH
access. It also lets the operator grant scoped, revocable access to
specific principals without sharing the master key or SSH credentials.

### 1.3 Relationship to the existing logging pipeline

All Eloquent services use a shared pino logger (`lib/surfaces/src/logger.ts`)
that writes structured JSON lines to stdout. A Hono request logger middleware
(`lib/surfaces/src/adapters/hono-logger.ts`) emits one `http_request` line
per request with correlation fields. Docker captures each container's
stdout/stderr and ships it to the host's systemd journal via the `journald`
logging driver configured in `docker-compose.yml`. There is no remote log
shipping — no Axiom, no Datadog, no Loki. Journald on the droplet is the
sole log destination. Tail sits downstream of all of this and reads what
journald has already collected.

### 1.4 Account integration boundary

**In-process reads (SELECT on account tables):** Bearer-token resolution
reads `account.api_keys` and `account.specialists` directly via the
hot-path SELECT grant (same pattern as `complete`, `models`, and `agents`).

**HTTP writes (delegated to ACCOUNT_BASE_URL):** None. Tail does not
create or modify account state.

---

## 2. Log source

### 2.1 How Eloquent services log

Every Eloquent service uses `createLogger({ service })` from
`lib/surfaces/src/logger.ts`:

- **Pino**, writing JSON lines to stdout in production, pino-pretty in dev.
- Built-in **redaction**: `req.headers.authorization`, `req.headers.cookie`,
  `headers.authorization`, `headers.cookie`, `*.api_key`, `*.apiKey`,
  `*.token`, `*.password`.
- Every line carries a `service` field identifying which service emitted it.
- ISO timestamps via `pino.stdTimeFunctions.isoTime`.

The Hono request logger middleware (`lib/surfaces/src/adapters/hono-logger.ts`)
adds one `http_request` line per completed request:

- `request_id`, `method`, `path`, `status`, `duration_ms`, `user_id`,
  `client_type`, `ip`.
- Level by status: info for < 400, warn for 4xx, error for 5xx.
- Reuses or generates `X-Request-Id` for correlation.

Non-pino containers (Caddy, Redis) write plain text or their own structured
formats to stdout/stderr.

### 2.2 Docker journald driver

Every container in `docker-compose.yml` uses the journald logging driver:

```yaml
x-logging: &default-logging
  driver: journald
  options:
    tag: "{{.Name}}"
```

Docker captures stdout/stderr from each container and writes it to the
host's systemd journal. Container names follow the pattern
`eloquent-<service>-1`. Retention is governed by
`/etc/systemd/journald.conf` (`SystemMaxUse=`, `SystemMaxFileSize=`).

### 2.3 How tail reads from journald

Tail reads the host journal using `journalctl --follow --output=json`
(spawned as a child process) or via the sd-journal C API through an FFI
binding / Node.js library. The child-process approach is simpler and
recommended for v1.

When following with `--output=json`, journalctl emits one JSON object per
line with structured fields. The fields relevant to Eloquent:

| Journald field | Content |
|----------------|---------|
| `CONTAINER_NAME` | Docker container name, e.g. `eloquent-complete-1`. Maps to Eloquent service. |
| `MESSAGE` | The log line written to stdout/stderr. For pino services, this is a JSON string. For Caddy/Redis, plain text. |
| `PRIORITY` | Syslog priority (0-7). Docker maps stdout to 6 (info), stderr to 3 (error). |
| `_TRANSPORT` | Usually `journal` or `stdout`. |
| `_HOSTNAME` | Host machine name. |
| `__REALTIME_TIMESTAMP` | Microsecond UNIX timestamp of when the entry was received by journald. |
| `__CURSOR` | Opaque journald cursor, usable for replay (`--after-cursor`). |
| `CONTAINER_TAG` | Same as the `tag` option — the container name. |

The `MESSAGE` field from a pino service is itself a JSON object:

```json
{"level":30,"time":"2026-06-08T14:32:01.123Z","service":"complete","msg":"request completed","request_id":"abc123","method":"POST","path":"/v1/chat/completions","status":200,"duration_ms":1420}
```

Tail parses the pino JSON out of `MESSAGE`, merges it with journald
metadata, and produces the normalized format described in section 6.

### 2.4 Mapping container names to Eloquent services

| Container name | Eloquent service |
|----------------|------------------|
| `eloquent-account-1` | `account` |
| `eloquent-agents-1` | `agents` |
| `eloquent-caddy-1` | `caddy` |
| `eloquent-jobs-1` | `jobs` |
| `eloquent-list-1` | `list` |
| `eloquent-lookup-1` | `lookup` |
| `eloquent-models-1` | `models` |
| `eloquent-polls-1` | `polls` |
| `eloquent-redis-1` | `redis` |
| `eloquent-surfaces-1` | `surfaces` |
| `eloquent-tail-1` | `tail` |

The mapping is prefix-stripping: remove `eloquent-` and the trailing
`-<N>` replica suffix. If a container name does not match this pattern,
it is reported as-is.

Note: the container formerly named `eloquent-complete-1` was renamed to
`eloquent-jobs-1` when the service was renamed from `complete` to `jobs`.
Logs from this service tag as `service:"jobs"`.

### 2.5 No remote shipping

There is no Axiom, Datadog, or Loki. Journald on the droplet is the sole
log destination. Tail reads from that same journal.

### 2.6 Reader auto-restart contract

The journalctl child process can die without warning: signals from the
host, journald rotation, OOM, transient ENOENT during package upgrades.
The reader treats every exit that wasn't requested via `stop()` as
recoverable and respawns the child after an exponential backoff:

- Initial delay: **250 ms** after the first unexpected close.
- Each subsequent close doubles the delay (500 ms, 1 s, 2 s, ...) up to a
  hard cap of **10 s**.
- The backoff counter resets to 250 ms as soon as a respawned child
  successfully produces stdout data — the spawn is considered healthy
  once it has emitted at least one byte.
- An explicit `stop()` call sets a shutdown flag and cancels any pending
  respawn timer; no further spawns happen.

Every restart attempt emits a structured `journald reader restarting`
log line via the configured logger (`attempt`, `delay_ms` fields) so
operators can correlate `/health` flapping with reader churn. Operators
should never see "silent dark" — a healthy `/health` response with the
reader stuck after an unrecorded exit.

---

## 3. Interface — streaming connections

### 3.1 Endpoint

```
GET /api/tail
```

Query parameters select filters (section 4). The transport is selected by
request headers (section 3.5).

### 3.2 WebSocket

```
GET /api/tail?service=complete&level=warn
Upgrade: websocket
Connection: Upgrade
```

Bidirectional. After the handshake, the server pushes log lines as text
frames (one JSON object per frame). The client can send filter update
messages mid-stream:

```json
{ "type": "filter", "service": "polls", "level": "error" }
```

The server applies the new filter immediately without reconnecting and
acknowledges with:

```json
{ "type": "filter_ack", "filters": { "service": "polls", "level": "error" } }
```

The client can send `{ "type": "ping" }` to keep the connection alive;
the server responds with `{ "type": "pong" }`.

### 3.3 SSE (Server-Sent Events)

```
GET /api/tail?service=complete&level=warn
Accept: text/event-stream
```

Server-push only. Each log line is an SSE event:

```
id: <journald __CURSOR>
event: log
data: {"service":"complete","level":"info","msg":"request completed",...}

```

The `id` field is the journald cursor. If the connection drops, the
browser sends `Last-Event-ID` and the server replays from that cursor
using the in-memory ring buffer. If the cursor has been evicted from
the ring buffer (older than `TAIL_BUFFER_LINES` entries) or unknown,
the server silently falls back to live-only streaming (no historical
replay). Filters cannot be changed mid-stream; the client must
reconnect with new query parameters.

A periodic `:keepalive` comment is sent every 15 seconds to prevent
proxies from closing idle connections.

### 3.4 HTTP chunked (default)

```
GET /api/tail?service=complete&level=warn
```

If the request has neither a WebSocket upgrade nor an `Accept:
text/event-stream` header, the response is `Transfer-Encoding: chunked`
with `Content-Type: application/x-ndjson`. Each chunk is a single JSON
line terminated by `\n` (NDJSON).

No mid-stream filter changes, no automatic reconnection. Useful for
piping to `jq`:

```bash
curl -N -H "Authorization: Bearer $KEY" \
  "https://tail.eloquentanalytics.com/api/tail?service=complete" | jq .
```

### 3.5 Transport selection summary

| Condition | Transport | Content-Type |
|-----------|-----------|--------------|
| `Upgrade: websocket` | WebSocket | — |
| `Accept: text/event-stream` | SSE | `text/event-stream` |
| Default | HTTP chunked | `application/x-ndjson` |

---

## 4. Filters

Filter parameters narrow the stream. They are applied server-side before
sending lines to the client — only matching lines are transmitted.

### 4.1 Query parameters

| Param | Type | Default | Purpose |
|-------|------|---------|---------|
| `service` | `text` | `*` (all) | Comma-separated Eloquent service names. `complete,polls` tails both. |
| `level` | `text` | `info` | Minimum severity. `warn` means warn + error + fatal. |
| `pattern` | `text` | — | Case-insensitive substring match on the `msg` field. |
| `regex` | `text` | — | Regex match on `msg`. Mutually exclusive with `pattern`. |
| `field` | `text` | — | Structured field match. Format: `key:value`. Repeatable. Example: `field=request_id:abc123&field=status:500`. Matches against `fields.*`. |
| `since` | `text` | — | ISO 8601 timestamp or duration (`5m`, `1h`, `30s`). Replay journal history from this point before switching to live tail. Maps to `journalctl --since`. |

### 4.2 Filter semantics

All active filters are ANDed together. A line must match all of them to
be forwarded. Within the `service` parameter, values are ORed (a line
from any listed service passes).

The `level` filter is a minimum threshold, not exact match. `level=warn`
passes warn, error, and fatal.

### 4.3 WebSocket filter updates

WebSocket clients can change filters mid-stream by sending:

```json
{
  "type": "filter",
  "service": "polls",
  "level": "debug",
  "pattern": "stripe"
}
```

The new filter replaces the old one entirely (not merged). Omitted fields
revert to defaults.

---

## 5. Authentication

Logs are sensitive. They contain request data, error stack traces, and
potentially secrets that leaked into log messages despite redaction.
Access is tightly controlled.

### 5.1 Auth model

The whitelist ACL is tail-specific and **stays in tail** (auth module
§1 explicitly scopes it out). It matches the bearer token / caller IP
against the `tail.whitelist` table tail owns, not against
`account.api_keys`, so it does NOT use the module's `createKeyValidator`.
What it DOES borrow from `eloquentsurfaces/auth` (§2): the `hashKey`
primitive for token hashing and the module's master-key comparison rule
(see below). The middleware also extracts WebSocket bearer tokens from
`Sec-WebSocket-Protocol: bearer-<token>` and the `?token=` / `?access_token=`
query params, because browser WebSocket clients cannot set headers.

Three auth paths, checked in order:

1. **Master key.** If the bearer token equals `ELOQUENT_API_KEY`, the
   request is authorized with full access to all services and all
   severity levels. No whitelist lookup required. The comparison
   follows the auth module's rule (§3.2): the master key matches only
   when it is **configured and non-empty** — an unset or empty
   `ELOQUENT_API_KEY` means the master path does not exist, never an
   empty-string equality that would let a blank token through.

2. **Whitelist by token hash.** If the bearer token's SHA-256 hash
   (computed with the module's `hashKey`) matches a row in `whitelist`
   where `auth_type = 'token'`, `is_active = true`, and `expires_at`
   is null or in the future, the request is authorized with the scopes
   from that row. `hashKey` is the unsalted lowercase-hex SHA-256 of the
   full token bytes — byte-identical to tail's prior local
   `createHash("sha256")` so existing token-hash rows still match.

3. **Whitelist by IP address.** If no bearer token is provided (or
   the token doesn't match), the service checks the caller's IP
   against `whitelist` rows where `auth_type = 'ip'`,
   `is_active = true`, and `expires_at` is null (permanent,
   non-expiring entry) or in the future. If a match is found, the
   request is authorized with that row's scopes. A null `expires_at`
   means the entry never expires — symmetric with the token-hash path
   (path 2). This is the path used by the owner's phone/browser after
   the auto-whitelist login hook (§5.2) — no token needed.

If none match, the request is rejected with `403`.

### 5.2 Auto-whitelist on owner login (self-hosted Auth0)

Tail self-hosts an Auth0 OIDC client at `tail.eloquentanalytics.com`. The
four OIDC routes are produced by the shared `createOidcAuth` factory from
**`eloquentsurfaces/auth`** (the platform-auth module, spec
`lib/surfaces/spec/auth.md` §4), not a private copy. Tail supplies the
factory its own config and two hooks; the OIDC dance (state cookie,
JSON token exchange, JWKS ID-token verification, sealed-cookie set,
returnTo handling) is the module's.

| Route | Purpose |
|-------|---------|
| `GET /api/auth/login` | Redirect to `https://<AUTH0_DOMAIN>/authorize` with a CSRF state cookie. |
| `GET /api/auth/callback` | Exchange the authorization code, verify the ID token against Auth0's JWKS, seal an `eq_tail_session` cookie, and — via the `onSessionCreated` hook — if the verified email claim matches `TAIL_OWNER_EMAIL`, upsert the caller's IP into `tail.whitelist` for 24 hours. |
| `GET /api/auth/logout` | Clear the session cookie and redirect to `https://<AUTH0_DOMAIN>/v2/logout`. |
| `GET /api/auth/me` | Return the current session as JSON, or `401` if absent. |

**Factory config.** `createOidcAuth<SessionBase>` is wired with
`cookieName: "eq_tail_session"`, `auth0Domain: AUTH0_DOMAIN`,
`auth0ClientId: TAIL_AUTH0_CLIENT_ID`,
`auth0ClientSecret: TAIL_AUTH0_CLIENT_SECRET`,
`sealSecret: AUTH0_SECRET`, `appBaseUrl: APP_BASE_URL`,
`secureCookies: NODE_ENV === "production"`, `defaultRedirect: "/app/"`.

**`onVerifiedIdentity` (bare identity passthrough).** Tail has no
specialist concept (§7 of the auth module). The hook maps the verified
ID-token claims straight to a `SessionBase` with `specialistId: null`:
`{ specialistId: null, auth0UserId: claims.sub, email: claims.email,
name?, picture? }`. Tail never returns a `{ redirect }` — every
verified login produces a session. The login is purely an identity
ceremony; the whitelist ACL (§5.1) remains the access gate.

**`onSessionCreated` (owner auto-whitelist).** Fire-and-forget hook run
after the session cookie is set. It compares the verified `email` claim
against `TAIL_OWNER_EMAIL`. When they match, it reads the caller's IP
(`x-forwarded-for` first, then `x-real-ip`) and upserts a row into
`tail.whitelist`:

- `auth_type = 'ip'`
- `ip_address = <caller IP>`
- `scopes = {"services":"*","level":"debug"}`
- `is_active = true`, `is_auto = true`
- `expires_at = now() + 24h`
- `label = "owner-auto:<ip>"`

Stale auto entries (`is_auto = true AND expires_at < now()`) are swept
on each upsert. This upsert is tail's **native** write — it is NOT the
surfaces `autoWhitelistOwner` HTTP hook (which agents/models use to call
tail over the network). Tail owns `tail.whitelist` and writes it
in-process. Because `onSessionCreated` is fire-and-forget, a failed
upsert never fails the login; the operator can still whitelist manually.

Non-owner logins still produce a sealed session — `/api/auth/me` will
return their identity — but no whitelist row is written, so the §5.1
gate keeps them out of `/api/tail` and the whitelist CRUD until the
operator adds them manually.

**Session shape (deliberate change).** Sessions are now `SessionBase`
(auth module §4.4): `{ specialistId: null, auth0UserId, email, name?,
picture? }`. Tail's former `createdAt` / `expiresAt` session fields are
**dropped** — the iron-webcrypto seal TTL (7 days) governs expiry, so a
redundant in-payload expiry is unnecessary. `email` is a required field
of `SessionBase`; a verified ID token always carries `sub`, and the
passthrough records `claims.email ?? ""`.

**When Auth0 is unconfigured.** All Auth0 env vars are optional
(`AUTH0_DOMAIN`, `TAIL_AUTH0_CLIENT_ID`, `TAIL_AUTH0_CLIENT_SECRET`,
`AUTH0_SECRET` default to `""`). The factory is constructed
unconditionally with empty strings — no throw at construct time
(preserving tail's prior no-throw-on-missing semantics). `/api/auth/me`
returns `401` with no cookie; `/api/auth/login` redirects to an
`/authorize` URL built from the empty domain; a real `/api/auth/callback`
fails at the JWKS fetch / token exchange and returns `401`. Boot is never
blocked by missing Auth0 config — local dev and unit tests run without it.

**Why IP-based:** Bearer tokens in WebSocket URLs are awkward on mobile
browsers. The owner logs in from their phone, the phone's IP is
whitelisted, and the dashboard can open in Safari without any extra
auth ceremony.

**Why self-hosted:** Earlier designs had account/polls/agents push the
owner's IP to tail via an internal `POST /api/whitelist/auto` hook.
That coupled every login surface to tail's API and required a shared
master key in the call path. Self-hosting Auth0 inside tail keeps the
boundary clean: tail decides for itself who its owner is and writes
the whitelist row in-process. The `/api/whitelist/auto` cross-service
endpoint has been removed.

### 5.3 What is NOT allowed

- **No "any valid bearer" access.** A valid API key that is not the
  master key and not on the whitelist cannot tail logs. Logs are
  operator-only.
- **No public access to log data.** The health endpoint and the static
  dashboard shell at `/app` (HTML/JS/CSS) are served unauthenticated — they
  carry no log data. Every route that returns log data (`/api/*`, including
  the `/api/tail` stream) requires whitelist auth; the dashboard
  authenticates when its WebSocket/SSE connects, using the `#token=` in the
  URL.

### 5.4 Scope enforcement

Even after auth succeeds, the connection's effective scope is the
intersection of what the caller requests (via filter parameters) and what
the whitelist row allows.

**Service scope.** If a whitelisted principal with
`scopes.services: ["complete"]` requests `?service=polls`, the
connection is rejected with `403` (not silently filtered to nothing).
When the principal omits the `service` parameter entirely, the scope's
allowed service list is injected into the filters automatically — the
caller gets only their permitted services without having to enumerate them.

**Level scope.** The scope's `level` field is the minimum severity the
principal may observe. When the principal omits the `level` parameter,
the effective level is clamped up to `max("info", scopes.level)` by
severity order — symmetric with the service-injection behavior above:

- If the scope minimum is at or below `"info"` (e.g. `"debug"`, `"info"`),
  the default `"info"` is preserved — the default is never lowered below
  `"info"` even for permissive scopes.
- If the scope minimum is above `"info"` (e.g. `"warn"`, `"error"`), the
  effective level is set to the scope minimum. No `403` is returned — the
  caller simply gets the most verbose stream their scope allows.

When the principal supplies an **explicit** `level` parameter that is below
the scope minimum (more verbose than allowed), the connection is rejected
with `403`. Only an explicitly-requested out-of-scope level is an error;
an omitted level is always accommodated by clamping.

---

## 6. Message format

Every log line delivered to the client is a JSON object with normalized
fields. The service parses the pino JSON inside the journald `MESSAGE`
field, merges it with journald metadata, and maps to this schema.

```json
{
  "ts": "2026-06-08T14:32:01.123Z",
  "service": "complete",
  "level": "info",
  "msg": "request completed",
  "container": "eloquent-complete-1",
  "cursor": "s=abc123;i=456;...",
  "fields": {
    "request_id": "abc123",
    "method": "POST",
    "path": "/v1/chat/completions",
    "status": 200,
    "duration_ms": 1420
  }
}
```

| Field | Type | Source |
|-------|------|--------|
| `ts` | `string` | ISO 8601 timestamp. From pino's `time` field. Falls back to journald's `__REALTIME_TIMESTAMP` (converted from microseconds). Falls back to `<now>`. |
| `service` | `string` | Eloquent service name, derived from `CONTAINER_NAME` (section 2.4). |
| `level` | `string` | Normalized severity: `trace`, `debug`, `info`, `warn`, `error`, `fatal`. See 6.1. |
| `msg` | `string` | From pino's `msg` field. For non-pino containers, the full `MESSAGE` text. |
| `container` | `string` | Journald `CONTAINER_NAME`. |
| `cursor` | `string` | Journald `__CURSOR`. Opaque; used for SSE `Last-Event-ID` replay. |
| `fields` | `object` | All other structured fields from the pino JSON line, minus `level`, `time`, `msg`, `pid`, `hostname`, `service`, `v`. Empty object for non-pino lines. |

### 6.1 Level normalization

| Source | Raw value | Normalized |
|--------|-----------|------------|
| Pino `level` field | `10` | `trace` |
| Pino `level` field | `20` | `debug` |
| Pino `level` field | `30` | `info` |
| Pino `level` field | `40` | `warn` |
| Pino `level` field | `50` | `error` |
| Pino `level` field | `60` | `fatal` |
| Journald `PRIORITY` | `0`-`3` (emerg..err) | `error` |
| Journald `PRIORITY` | `4` (warning) | `warn` |
| Journald `PRIORITY` | `5`-`6` (notice, info) | `info` |
| Journald `PRIORITY` | `7` (debug) | `debug` |
| Text containing `ERROR` or `ERR` | — | `error` |
| Text containing `WARN` or `WRN` | — | `warn` |
| Everything else | — | `info` |

When pino's numeric `level` is present, it takes precedence. Otherwise
fall back to journald `PRIORITY`, then text pattern matching.

---

## 7. Database

The service owns the `tail` schema. Minimal — logs themselves come from
journald, not Postgres.

### 7.1 Table: `whitelist`

Controls who can connect to the tail stream. The operator manages this
list via admin endpoints.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY, default `<server-generated>` |
| `label` | `text` | NOT NULL — human-readable note ("Phil's CLI", "monitoring agent", "owner-auto:203.0.113.42") |
| `auth_type` | `text` | NOT NULL, CHECK in `('token', 'ip')` — how this entry is matched |
| `token_hash` | `text` | nullable, UNIQUE — SHA-256 of a dedicated tail bearer token. Required when `auth_type = 'token'`. |
| `ip_address` | `text` | nullable, UNIQUE — IP address. Required when `auth_type = 'ip'`. |
| `scopes` | `jsonb` | NOT NULL, default `'{"services":"*","level":"debug"}'` |
| `is_active` | `boolean` | NOT NULL, default `true` |
| `is_auto` | `boolean` | NOT NULL, default `false` — true for entries created by the login hook (§5.2) |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |
| `expires_at` | `timestamptz` | nullable — auto-revoke after this time |

Constraint: exactly one of `token_hash` or `ip_address` must be
non-null (enforced by a CHECK or partial unique indexes).

The `scopes` field restricts what the principal can tail:

```json
{
  "services": ["complete", "polls"],
  "level": "warn"
}
```

`"services": "*"` means all services. `"level"` is the minimum severity
the principal can see (they cannot request a lower level than this).

### 7.2 Table: `connections`

Audit log of streaming connections. Append-only.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY, default `<server-generated>` |
| `whitelist_id` | `uuid` | nullable, FK -> `whitelist(id)` — null for master key connections |
| `transport` | `text` | NOT NULL, CHECK in `('websocket', 'sse', 'chunked')` |
| `filters` | `jsonb` | NOT NULL — the filter set at connect time |
| `remote_addr` | `text` | nullable |
| `user_agent` | `text` | nullable |
| `connected_at` | `timestamptz` | NOT NULL, default `<now>` |
| `disconnected_at` | `timestamptz` | nullable — set when the connection closes |
| `lines_sent` | `bigint` | NOT NULL, default `0` — total log lines delivered |

#### Audit-write failure — fail closed (owner decision 2026-06-14)

The audit INSERT is the source of truth. If the `INSERT INTO tail.connections`
write fails (DB hiccup, constraint violation, connection loss), the transport
MUST be closed immediately — not left open as a silent dead stream.

**Why:** a connection that is not in the audit log is also not in the in-memory
`ConnectionTracker` map (the `register()` implementation awaits the INSERT
before calling `connections.set`, so a rejected INSERT leaves the map clean).
That means `broadcast` never feeds the stream, and `GET /api/connections` never
lists it. The client holds an open socket that receives no data and is invisible
to the operator. Closing the transport on INSERT failure makes the failure
explicit: the client gets a closed stream and can reconnect; the operator sees
no phantom connection.

**Behavior per transport:**

- **WebSocket:** `ws.close()` is called from the `onOpen` handler. A 503 status
  is not possible because the WebSocket upgrade handshake is already complete.
- **SSE:** `controller.close()` is called. Response headers are already
  committed inside `ReadableStream.start()`. Any keepalive interval started
  after the register call must be cleared before closing.
- **Chunked NDJSON:** same as SSE — `controller.close()`, keepalive interval
  cleared.

A structured warning must be logged at each site before closing so operators
can correlate audit failures with stream drops. The warning must not be
swallowed.

---

## 8. HTTP surface (non-streaming)

All routes under `/api` except `/api/tail`. Responses are JSON. Errors
are `{"error": "<message>"}`.

### Read tools

The routes in this group observe state. Their backing functions are
read tools: sibling services may import them and call them in-process
against the shared Postgres — cross-schema grants are SELECT-only, so
the database itself enforces read-only access. Route numbering is
preserved from the pre-reorganization layout so existing
cross-references remain valid.

### 8.1 `GET /health`

Unauthenticated. Returns `{ status, service, db, journal, timestamp }`.
The `db` field indicates whether the service can reach Postgres.

`journal` reports the **live** state of the journalctl child process, not
just whether the JournalReader handle was constructed at startup:

| Value | Meaning | HTTP status | `status` field |
|-------|---------|-------------|----------------|
| `following` | Reader exists and its child process is running. | 200 | `ok` |
| `stopped` | Reader exists but the child has exited (see §2.6). | 503 | `degraded` |
| `unavailable` | No reader was constructed (dev mode, journalctl not installed). | 200 | `ok` |

`stopped` flips the response to HTTP 503 so Docker healthchecks and the
load balancer can react. `unavailable` stays 200 because it is the
expected state in local dev. The healthcheck does NOT itself trigger a
restart — the reader's own auto-restart loop (§2.6) handles that.

### 8.2 `GET /api/tail`

The streaming endpoint (section 3). Auth: whitelist or master key.

### 8.3 `GET /api/whitelist`

Auth: master key. List all whitelist entries.

Response: `{ entries: [{ id, label, auth_type, ip_address, scopes, is_active, is_auto, created_at, updated_at, expires_at }] }`.
`ip_address` is included only for `auth_type = 'ip'` entries.
Token hashes are never returned.

### 8.7 `GET /api/connections`

Auth: master key. List active connections.

Response:

```json
{
  "connections": [
    {
      "id": "...",
      "whitelist_id": "...",
      "transport": "websocket",
      "filters": { "service": "complete", "level": "warn" },
      "connected_at": "2026-06-08T14:00:00Z",
      "lines_sent": 1423
    }
  ]
}
```

### Mutate tools

The routes in this group effect state. They are only legitimately
reachable through this service's HTTP boundary (auth, audit): anything
outside the container — including sibling services — must call them
over HTTP, never by import.

### 8.2a Auth0 self-hosted login

Tail self-hosts an Auth0 OIDC client via the shared `createOidcAuth`
factory (`eloquentsurfaces/auth` §4; see §5.2). The four auth routes are
public — they do NOT go through the §5 whitelist gate (the gate only
protects streaming + admin endpoints).

| Route | Purpose |
|-------|---------|
| `GET /api/auth/login` | Redirect to Auth0 `/authorize`. Optional `?returnTo=/path` is honoured if it parses as a same-origin relative path. |
| `GET /api/auth/callback` | Exchange the code, verify the ID token, seal the session cookie, and (when `email === TAIL_OWNER_EMAIL`) upsert `tail.whitelist` for the caller IP via the `onSessionCreated` hook. Redirects to the stashed `returnTo` or `/app/`. |
| `GET /api/auth/logout` | Clear the session cookie and redirect to Auth0 `/v2/logout`. |
| `GET /api/auth/me` | Return the current session JSON (`{ specialistId: null, auth0UserId, email, name?, picture? }`), or `401` if absent. |

The `/api/auth/me` body is the module's session shape minus internal
fields (auth module §4.4). For tail this is `SessionBase` with
`specialistId: null` always present. This is a **deliberate change**
from tail's prior `{ auth0UserId, email?, name? }` body: `specialistId`
(always `null`) is now included, and `email` is always present (empty
string when the ID token omits it) rather than conditionally omitted.

See §5.2 for the owner auto-whitelist write that happens via the
`onSessionCreated` hook.

### 8.4 `POST /api/whitelist`

Auth: master key. Add an entry.

Body:

```json
{
  "label": "Monitoring agent",
  "token": "tail_abc123...",
  "scopes": { "services": ["complete", "polls"], "level": "warn" },
  "expires_at": "2026-07-01T00:00:00Z"
}
```

The `token` field is required. Its SHA-256 hash is stored. The plaintext
is never stored and is shown only in the creation response.

Alternatively, pass `auth_type: "ip"` with an `ip_address` field instead
of `token` to create an IP-based whitelist entry directly.

Response: `201` with the created entry (including `token` in plaintext
for the caller to save).

### 8.5 `DELETE /api/whitelist/:id`

Auth: master key. Removes a whitelist entry. Active connections from
this token are terminated immediately.

### 8.6 `PATCH /api/whitelist/:id`

Auth: master key. Update `label`, `scopes`, `is_active`, or
`expires_at`. Active connections from this token are re-evaluated against
the new scopes; if they no longer qualify, they are terminated.

### 8.8 `DELETE /api/connections/:id`

Auth: master key. Forcibly disconnect an active connection.


---

## 9. Configuration

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | yes | — | Postgres connection (`tail` role). |
| `ELOQUENT_API_KEY` | yes | — | Master key for admin routes and full tail access. |
| `APP_BASE_URL` | no | `http://localhost:3000` | Public origin (used in surfaces config and CORS). |
| `PORT` | no | `3000` | HTTP listen port. |
| `NODE_ENV` | no | `development` | Production mode gates logging format. |
| `TAIL_BUFFER_LINES` | no | `1000` | Single global in-memory ring buffer size (number of entries) for cursor-based replay. |
| `TAIL_KEEPALIVE_MS` | no | `15000` | SSE/chunked keepalive interval. |
| `TAIL_MAX_CONNECTIONS` | no | `20` | Maximum concurrent streaming connections. |
| `JOURNAL_PATH` | no | — | Override journal directory. If set, `journalctl` is invoked with `--directory`. Useful when the host journal is volume-mounted to a non-default path. |
| `TAIL_OWNER_SUBJECT` | no | — | Reserved for legacy cross-service hooks. The self-hosted Auth0 flow (§5.2) matches the platform owner by **email** instead, via `TAIL_OWNER_EMAIL`. |
| `AUTH0_DOMAIN` | no (yes for OAuth) | — | Shared Auth0 tenant domain (e.g. `eloquent.us.auth0.com`). Same value across services. |
| `TAIL_AUTH0_CLIENT_ID` | no (yes for OAuth) | — | Client id of the tail-specific Auth0 application. Each Eloquent service has its own Auth0 app. |
| `TAIL_AUTH0_CLIENT_SECRET` | no (yes for OAuth) | — | Client secret for the tail Auth0 application. |
| `AUTH0_SECRET` | no (yes for OAuth) | — | Shared cookie-sealing key for iron-webcrypto. ≥ 32 bytes. Same value across services so sessions remain decryptable after a deploy. |
| `TAIL_OWNER_EMAIL` | no | — | Email of the platform owner. When a successful Auth0 callback's verified `email` claim matches, the caller IP is upserted into `tail.whitelist` for 24 hours (§5.2). |

**Note:** Tail does not need `ACCOUNT_BASE_URL` or `ACCOUNT_API_KEY`
because it never writes to account. It reads `account.api_keys` and
`account.specialists` directly via the cross-schema SELECT grant for
bearer token resolution.

---

## 10. ServiceProfile

```ts
const tailServiceProfile: ServiceProfile = {
  coreClaim: "Real-time log streaming for the Eloquent platform",
  tagline:
    "Follow the platform's logs in real time over WebSocket, SSE, or " +
    "plain HTTP. Filter by service, severity, text pattern, or " +
    "structured field.",
  summary:
    "Tail reads from the host's systemd journal — where Docker's " +
    "journald driver ships every container's stdout — and streams " +
    "normalized JSON to authenticated clients. The operator maintains " +
    "a whitelist of who can connect. Filters narrow the stream " +
    "server-side. Three transports (WebSocket, SSE, HTTP chunked) " +
    "deliver the same structured format.",
  useWhen: [
    "You need to watch platform logs in real time.",
    "You are debugging an issue and need to see what a service is doing right now.",
    "You want to monitor errors across all services from a single stream.",
    "You need to give a debugging agent temporary log access without sharing SSH.",
  ],
  doNotUseWhen: [
    "You need to search historical logs beyond journald retention.",
    "You need log aggregation, metrics, or dashboards.",
    "You need to modify service behavior (use the service's own API).",
    "You need to manage containers (use Docker directly).",
  ],
  inputs: [
    "Filter parameters: service names, severity level, text pattern, field matches.",
    "A since timestamp for replaying recent history.",
  ],
  outputs: [
    "A stream of structured JSON log entries matching the filters.",
    "Whitelist and connection management for access control.",
  ],
  decisionRule:
    "Choose tail when you need to see what the platform is doing right " +
    "now. It is the real-time debugging window for the operator.",
  endpoint: "GET /api/tail",
};
```

---

## 11. Surfaces

Standard `eloquentsurfaces` integration. The service registers
`builtinSurfaces` from `eloquentsurfaces`, supplies the ServiceProfile
above, and two prebuilt distributions.

| Face | Path | How it's mounted |
|------|------|------------------|
| agent | `GET /` | `eloquentsurfaces` distribution mechanism |
| API | `GET /api/*` | Hono route handlers (section 8) |
| human | `GET /app`, `/app/*` | `@hono/node-server/serve-static` |

Web auth gate uses the whitelist model from §5: master key, token hash,
or IP-based access. Tail also self-hosts its own Auth0 OIDC client
(§5.2) — the owner logs in at `tail.eloquentanalytics.com/api/auth/login`
and, on a successful callback whose verified email matches
`TAIL_OWNER_EMAIL`, the service upserts the caller's IP into the
whitelist for 24 hours. The streaming endpoint (`/api/tail`) requires
whitelist auth (section 5); the static dashboard shell at `/app` is served
publicly (it carries no log data — the `#token=` gates the stream at
connect time). The Auth0 routes
(`/api/auth/{login,callback,logout,me}`) are public so the browser can
complete the round trip.

**Principal bridging (deferred).** The surfaces `mountAll` call takes a
`resolvePrincipal` callback (auth module §7). Tail's whitelist ACL does
not produce the module's `eqAuth` context key — it sets its own
`tailAuth` (master / token / ip) — so the module's `principalFromAuth`
helper has nothing to read. Tail keeps the `{ kind: "anonymous" }`
principal stub at the web mount: there is no specialist concept, and
`surface_activation` telemetry from the operator-only console does not
need agent attribution. Mapping `tailAuth.method === "master"` to an
`eqAuth`-shaped principal is the lighter-touch alternative and is left
deferred — adopting it would mean synthesizing an `AuthResult` for a
context key nothing else in tail reads.

The **agent console** at `/` follows
`dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`: semantic structure first,
headings that describe content and structure, native controls,
accessible names, explicit state exposure. Shows: active connections,
whitelist summary, available services, and a tool to start a tail
stream.

The **human dashboard** at `/app/` follows
`dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` Strategy 2 hybrid steering.
It is a full web application with two responsive layouts. Both use
no build step, no framework, semantic HTML, accessible, plain ESM +
inline CSS. The dashboard detects viewport width on load and on
resize, switching between the two layouts at a breakpoint of 768px.

#### Desktop layout (>= 768px)

The desktop view is a full operational console:

- **Live log viewer** — the primary panel. A scrolling pane of log
  lines rendered as structured rows with color-coded severity badges,
  service chips, timestamps, and expandable field detail. Auto-scroll
  follows the tail; scrolling up pauses auto-scroll and shows a
  "jump to bottom" affordance.
- **Filter sidebar** — persistent left-hand panel with: service
  toggle switches (one per Eloquent service, color-coded), level
  threshold selector, pattern/regex text input, structured field
  filters (add/remove key=value pairs). Changes apply immediately
  to the live stream.
- **Connection status bar** — top bar showing transport type
  (WebSocket/SSE), connection duration, lines received, current
  filter summary, and a reconnect button.
- **Whitelist management** — a secondary view (tab or route) for
  managing the whitelist: list entries, add new tokens, revoke,
  edit scopes, set expiry.
- **Active connections** — a secondary view showing who else is
  connected right now.
- **Context on hover/click** — clicking a log line expands it to
  show all structured fields, the raw pino JSON, the journald
  cursor, and a "copy as JSON" button. Request ID fields are
  clickable to filter the stream to that request.

#### Mobile layout (< 768px, optimized for iPhone)

The mobile view is a dedicated log-watching experience — designed for
glancing at your phone to see what the platform is doing right now.
Context is sacrificed for density and readability at small sizes:

- **Full-screen log stream** — the entire viewport is the log stream.
  No sidebar, no tabs, no chrome except a minimal top bar. Each line
  shows: colored severity dot, service name (abbreviated — `acc`,
  `agt`, `cdy`, `jbs`, `lst`, `lkp`, `mdl`, `pol`, `rds`, `srf`,
  `tal`), and the message text, truncated to fit. Timestamp is omitted
  from the line; shown on tap.
- **Tap to expand** — tapping a line expands it inline to show full
  message, timestamp, request ID, and key structured fields. Tap
  again to collapse.
- **Pull-down filter drawer** — swiping down from the top bar reveals
  a compact filter drawer: service chips (tap to toggle), level
  selector (horizontal pill group), and a pattern text input.
  Releasing snaps the drawer closed and the filter applies.
- **Connection indicator** — a small colored dot in the top bar:
  green = connected, yellow = reconnecting, red = disconnected.
  Tap to see connection details and reconnect.
- **No whitelist management on mobile** — whitelist admin is
  desktop-only. The mobile view is purely for log watching.
- **Dark theme default** — mobile uses a dark background with light
  text for readability in all lighting conditions. Desktop follows
  system preference.
- **Wake lock** — requests a screen wake lock (via the Wake Lock API)
  so the screen stays on while tailing. Released when the page is
  backgrounded.

#### Responsive detection

Viewport detection uses `window.matchMedia('(max-width: 767px)')` with
a `change` listener, not just initial load. The layout switches
live if the viewport changes (e.g., rotating an iPad). CSS uses a
single `@media (max-width: 767px)` breakpoint. No separate mobile
page — one HTML document, two CSS layouts, minimal JS branching.

#### Page design / styling — typography and contrast floor

These are hard gates on both web shells (agent console at `/` and
human dashboard at `/app/`), not suggestions. They exist because
operators read this console in dark rooms — often watching live logs
on a phone at night — and because agent screenshots are routinely
downscaled.

**Agent console (`/`)** — small inline `<style>` block:

- **Monospace throughout.** Font stack:
  `ui-monospace, SFMono-Regular, Menlo, "Courier New", monospace`.
  Headings, body, labels, table cells, log stream — all monospace.
- **0.875rem minimum.** No text smaller than `0.875rem` (14px at the
  default root size), including format hints, table captions, nav
  links, and the log-stream area. No fine-print tier.
- **Contrast floor.** Light mode: primary text `#222` on `#fff`;
  muted/secondary text no lighter than `#444` (WCAG AA 4.5:1 floor).
  Nothing informative may be lighter than `#444`.
- **Explicit dark-mode block.** The stylesheet ships a
  `@media (prefers-color-scheme: dark)` override: background `#0d0d0d`
  or `#111`, primary text `#eee`, muted text `#aaa`, links `#6ab0f5`,
  raised surfaces (pre / code) `#1a1a1a`. Never rely on browser
  auto-inversion — every light-mode color has a declared dark-mode
  counterpart.
- **Large targets; one obvious primary action per section; destructive
  actions visually distinct** (border + explicit label), never
  color-only.

**Human dashboard (`/app/`)** — external `styles.css`:

- Same 0.875rem minimum applies to all body text, status bar, table
  cells, and log-entry rows. The log stream is the primary view;
  operators must be able to read it in low-light conditions.
- The desktop layout follows system preference via
  `@media (prefers-color-scheme: dark)`: background `#0d0d0d`,
  primary text `#eee`, muted text `#aaa`, card/raised surfaces
  `#1a1a1a`, borders `#2a2a2a`, brand links `#6ab0f5`.
- Mobile already defaults to a dark theme (dark background + light
  text via the `@media (max-width: 767px)` block) — that block is
  not replaced, but its contrast values must also meet the 4.5:1 floor.
- Log-level badge colors in dark mode must maintain ≥ 4.5:1 contrast
  against the dark background (`#0d0d0d` / `#111`). Saturated light
  colors on dark are acceptable; dark colors on dark are not.
- The `color-scheme` declaration must be `light dark` (not `light`
  alone) so the browser knows both modes are handled.

---

## 12. Docker integration

### 12.1 No Docker socket required

Tail reads from **journald**, not the Docker Engine API. It does not need
`/var/run/docker.sock` mounted. Instead, it needs access to the host's
systemd journal.

### 12.2 Journal access

The host's journal must be available inside the container. Two options:

1. **Volume mount** (recommended): mount `/var/log/journal` (or
   `/run/log/journal` on systems using volatile storage) into the
   container as a read-only bind mount. The container runs `journalctl`
   with `--directory=/var/log/journal` to read from the mounted path.

2. **Host journal socket**: if the container shares the host's
   `/run/systemd/journal/socket`, `journalctl` can read natively. This
   requires the container to have appropriate permissions.

```yaml
# docker-compose.yml addition
tail:
  build: .
  image: eloquent:latest
  restart: unless-stopped
  logging: *default-logging
  env_file:
    - .env
  environment:
    ELOQUENT_SERVICE: tail
    PORT: "3000"
    NODE_ENV: production
    APP_BASE_URL: https://tail.eloquentanalytics.com
    DATABASE_URL: ${TAIL_DATABASE_URL}
    ELOQUENT_API_KEY: ${ELOQUENT_API_KEY__TAIL}
  volumes:
    - /var/log/journal:/var/log/journal:ro
    - /run/log/journal:/run/log/journal:ro
  depends_on:
    - account
```

Both journal paths are mounted because the active one depends on
host configuration. `journalctl` uses whichever exists.

### 12.3 Caddy addition

```
# Caddyfile addition
tail.eloquentanalytics.com {
    reverse_proxy tail:3000
}
```

### 12.4 Security considerations

Mounting the journal directory gives the container read access to all
journal entries on the host, not just Docker container logs. This is
acceptable because:

- The mount is read-only.
- Tail is operator-only (whitelist + master key auth).
- The alternative (SSH access to the Droplet) provides strictly more
  access than a read-only journal mount.
- Unlike mounting the Docker socket, journal read access cannot be
  used to manipulate containers.

---

## 13. Implementation status

The service is implemented. Auth was migrated to the shared
`eloquentsurfaces/auth` module (auth.md §8, tail row): the OIDC half —
`routes/auth.ts` and the OIDC portion of `lib/session.ts` — is replaced
by the `createOidcAuth` factory (§5.2). The whitelist ACL middleware
(`middleware/auth.ts`) stays local but now hashes tokens with the
module's `hashKey` and follows the module's configured-and-non-empty
master-key rule (§5.1). Tail's prior session `createdAt` / `expiresAt`
fields are dropped (iron TTL governs). Build sequence (historical):

1. Database schema (`tail` schema: whitelist, connections tables).
2. Bootstrap SQL addition: `tail` role, schema, cross-schema grants
   for `account.api_keys` and `account.specialists`.
3. Journald reader: spawn `journalctl --follow --output=json`, filter
   by `CONTAINER_NAME`, parse JSON output, extract pino JSON from
   `MESSAGE`, normalize into the common format (section 6).
4. ServiceModule (`lib/tail/src/service.ts`).
5. Auth middleware (master key + whitelist token hash lookup).
6. Streaming endpoint (`GET /api/tail`) with WebSocket, SSE, and
   chunked transport selection.
7. Filter engine (service, level, pattern, regex, field matching).
8. Admin routes (whitelist CRUD, connections list).
9. In-memory ring buffer for SSE `Last-Event-ID` replay using
   journald cursors.
10. Web surfaces (agent console, human dashboard with live log viewer).
11. Docker/Caddy (`ELOQUENT_SERVICE=tail`, `tail.eloquentanalytics.com`,
    journal volume mounts).
12. Dockerfile update: ensure `journalctl` / `systemd` client libraries
    are available in the image.
13. Entrypoint update: add `tail)` case to `docker/entrypoint.sh`.

---

## 14. References

- `lib/surfaces/src/logger.ts` — shared pino logger used by all
  services. Defines the JSON line format that appears in journald
  `MESSAGE` fields.
- `lib/surfaces/src/adapters/hono-logger.ts` — Hono request logger
  middleware. Defines the `http_request` log line schema.
- `docker-compose.yml` — the `x-logging` anchor that configures the
  `journald` driver with `tag: "{{.Name}}"` for all containers.
- `lib/jobs/spec/SPEC.md` — sibling service spec.
- `lib/account/spec/SPEC.md` — identity, API keys, specialist
  hierarchy, cross-schema read grants.
- `lib/surfaces/spec/auth.md` — the platform-auth module. §2 key
  crypto (`hashKey`), §3.2 master-key comparison rule, §4
  `createOidcAuth` + sealed sessions, §8 adoption map (tail row), §9
  deliberate behavior changes. Tail builds its local whitelist ACL on
  this module's primitives.
- `dev/SERVICE_ACTIVATION.md` — ServiceModule contract, three-face
  routing.
- `Caddyfile` — subdomain routing.
- `Dockerfile` — single-image build for all services.
- `docker/entrypoint.sh` — `ELOQUENT_SERVICE` dispatcher.
- `db/bootstrap.sql` — schema provisioning, role grants.
- `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md` — agent-facing web design
  principles, accessibility as agent interface, HTML structure,
  scoring rubric.
- `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` — Strategy 2 hybrid
  steering, human-facing design, draft/read-only degradation,
  copy library.
