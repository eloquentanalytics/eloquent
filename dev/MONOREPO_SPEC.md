# Eloquent monorepo architecture

This document explains how the services under `lib/` combine into one deployable, how environment configuration decides what each deployment actually does, and how the shared database keeps services isolated by write scope while letting them read freely.

It assumes you have read the top-level `README.md`, which covers the repo layout and the `scripts/scope.sh` workflow. That scoping is a commit-time guardrail. The behavior described here is the runtime counterpart.

## One artifact, many shapes

There is a single build and a single deployable artifact. Every service in `lib/` is compiled into the same image. Nothing is published or deployed per service. What changes between a polls-only box, a completion-only box, and an everything box is the environment passed at boot, not the code or the build.

This works because a service is not a server. A service is two things: a `Backend` (a map of tool names to handlers, plus their descriptors) and a set of surface registrations that know how to turn inbound HTTP into a `ToolCall`. Both come from `lib/surfaces`. The handlers carry the logic; the surfaces carry the routing. Neither one owns a port or a process.

The composition root reads configuration, decides which services are active, merges their backends into one `Backend`, and calls `mountAll` once against a single HTTP server. That single call is the whole deployment.

## How routing works

`lib/surfaces` is the middleware everything routes through. The flow for any request is the same regardless of which services are present.

A request arrives. The mounted surfaces inspect it (path, headers, user-agent, body) and the matching one builds a `ToolCall` with a canonical tool name like `poll_question` or `complete_chat`. The library's `runDispatch` resolves that name against the merged `Backend.handlers`, invokes the handler, and presents the result. Activation telemetry is emitted as a side effect, tagged with the surface and the tool.

The tool name is the contract. A surface never knows or cares whether `complete_chat` runs in this process or in another deployment three regions away. That indirection is what lets any combination of services live anywhere.

## Local versus remote backends

Each tool in the merged backend resolves one of two ways.

A local tool is wired directly to the service's own handler, imported from `lib/<service>`. The call runs in-process.

A remote tool is wired to `httpProxyHandler({ baseUrl, auth })`, also from `lib/surfaces`. The proxy forwards the `ToolCall` as a POST to `${baseUrl}/tools/<tool>` on another Eloquent deployment and returns its result. From the surface's point of view nothing is different.

So "deploy any combination anywhere" is not a slogan, it is the proxy. A frontend box can mount the polls surfaces, run the polls handlers locally, and resolve every `complete_*` tool by proxying to a completion box that has those handlers active. Move the boundary by changing which tools are local and which are remote. No code edits.

```
  Box A  (ELOQUENT_SERVICES=polls,surfaces)        Box B  (ELOQUENT_SERVICES=complete)
  +-----------------------------+                  +-----------------------------+
  | surfaces middleware         |                  | surfaces middleware         |
  |   poll_*   -> local handler |    POST /tools/  |   complete_* -> local       |
  |   complete_* -> httpProxy --+----------------->|                             |
  +-----------------------------+                  +-----------------------------+
```

An all-in-one deployment is the degenerate case where every tool is local and there is no proxy hop.

## Configuration model

Boot configuration is environment only. The proposed variable scheme:

```
ELOQUENT_SERVICES=polls,surfaces          # which services this box activates
ELOQUENT_POLLS_MODE=local                 # local | remote, per service
ELOQUENT_COMPLETE_MODE=remote             # historical: was for the complete service (now jobs)
ELOQUENT_COMPLETE_URL=https://complete.internal  # historical: pre-rename origin
ELOQUENT_COMPLETE_TOKEN=...               # historical: bearer used by httpProxyHandler
SURFACES_ENABLE=robots_txt,llms_txt,...   # optional pattern_id allowlist
DATABASE_URL=postgres://.../eloquent      # one database, shared
```

> **Historical note**: The `ELOQUENT_COMPLETE_MODE`, `ELOQUENT_COMPLETE_URL`, and
> `ELOQUENT_COMPLETE_TOKEN` variable names above are a pre-implementation sketch
> from before the service was renamed to `jobs`. These env names have never been
> implemented in code. Do **not** rename them — they are aspirational placeholders
> in an unbuilt composition root. The actual deployed service uses `ELOQUENT_SERVICE=jobs`
> (singular, see `dev/SERVICE_ACTIVATION.md`).

`ELOQUENT_SERVICES` is the activation list. For each entry the composition root either imports the service's handlers (`local`) or builds a proxy handler from the service's URL and token (`remote`). A service that is neither local nor remote is simply absent, and its tools 404 if a surface tries to call them.

`SURFACES_ENABLE` maps onto `SurfacesConfig.enable`, the allowlist already supported by `mountAll`. Leaving it unset mounts every surface the active services registered. Setting it narrows the public surface area without touching which tools exist.

One rule the composition root must enforce: tool names are a single global namespace across the merged backend. Two services cannot both register `get_balance`. Prefix tool names by service domain to keep them distinct.

## The composition root

This is the piece that does not exist yet and needs to be built. It is small. At `src/` (root level, above `lib/`) it should:

1. Parse `ELOQUENT_SERVICES` and the per-service mode variables.
2. For each active service, obtain a partial `Backend`. Local services export theirs; remote services get a backend whose handlers are all `httpProxyHandler` instances pointed at the remote URL.
3. Merge the partial backends into one `Backend`, failing loudly on a tool-name collision.
4. Collect the surface registrations from the active services.
5. Call `mountAll({ backend, config, enable, presenters, telemetry })` against one Hono server and listen.

Everything below that root already lives in `lib/`. The root is glue, not logic.

## Database scope

There is one database. Inside it each service owns a Postgres schema named after the service: `polls`, `jobs`, `surfaces`, and so on for anything added later. The schema name matches the `lib/<service>` directory name, so the same word identifies a service in the repo, in `scope.sh`, and in the database.

Reads are open. Every service connects with a role that can `SELECT` across all schemas, so the jobs service can read poll results, the polls service can read job usage, and cross-service queries need no special plumbing.

Writes are closed to the owner. A service may only `INSERT`, `UPDATE`, `DELETE`, and run DDL inside its own schema. This is enforced in the database with per-service roles, not in application code, so a bug or a rogue query cannot write across the boundary.

```sql
-- One role per service. Read everywhere, write only its own schema.
CREATE ROLE polls_svc LOGIN PASSWORD '...';

-- Read access to the whole database.
GRANT USAGE ON SCHEMA polls, jobs, surfaces TO polls_svc;
GRANT SELECT ON ALL TABLES IN SCHEMA polls, jobs, surfaces TO polls_svc;
ALTER DEFAULT PRIVILEGES IN SCHEMA polls, jobs, surfaces
  GRANT SELECT ON TABLES TO polls_svc;

-- Write access only inside its own schema.
GRANT CREATE ON SCHEMA polls TO polls_svc;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA polls TO polls_svc;
ALTER DEFAULT PRIVILEGES IN SCHEMA polls
  GRANT INSERT, UPDATE, DELETE ON TABLES TO polls_svc;
```

Each service connects with its own role even when several services share one process. The connection string sets `search_path` to the service schema so unqualified table names resolve to the right place, while fully qualified names (`jobs.jobs`) reach across for reads.

A subtlety worth stating: the write boundary is per service, not per process. Two co-deployed services in the same image still use separate database roles and separate connections. Co-location is a deployment convenience and never widens what a service may write.

## Why scope shows up twice

The same service boundary is enforced at two different moments, and that redundancy is deliberate.

At commit time `scripts/scope.sh` keeps a developer working in `lib/polls` from accidentally committing changes to `lib/jobs`. That protects the source.

At run time the per-schema database roles keep the polls handlers from writing completion data even though both can read everything. That protects the data.

Neither replaces the other. The first is about who edits what, the second is about who writes what, and a healthy monorepo wants both walls standing.
