# Eloquent Surfaces — Module Specification

Status: draft / design
Audience: whoever implements the `eloquentsurfaces` extraction
Reference codebase: `/Users/philipodonnell/Projects/eloquentpoll` (this repo)

> **Spec-leads banner.** This revision splits surfaces into two parts — a
> stateless **framework library** (Part 1) and a stateful **catalog site**
> (Part 2). The split itself, the `surfaces` Postgres schema, the catalog's
> read/mutate tools, boot-time registration, the a2a route-ownership
> resolution, and the migration plan are **spec-leading-implementation**: they
> describe the target, not today's running behavior. Today's `src/` still
> implements **in-process aggregation** — every service self-describes its
> surfaces in-process at request time and any catalog view is assembled from
> the live in-memory registry, not from a database. Until impl lands the
> catalog site, **the frozen triple (spec + src + test) at current `main`
> remains the authority for running behavior.** Where a section below
> introduces a contract that no code implements yet, it is tagged `spec-leads`.
> Where it restates a contract that code already honors, it is
> behavior-preserving and the triple governs.

## reading_order — the two parts

The document is organized as two parts plus the cross-cutting material both
share. Read it as a unit, but keep the boundary sharp:

- **Part 1 — Framework library** (`framework_library`, and the `domain_model`,
  `tracing_mechanism`, `framework_adapter`, `public_api_sketch`,
  `package_layout`, `telemetry_spec_details` sections it owns). The pure,
  stateless mechanism every service imports to expose its tools. No schema, no
  state, **no service identity of its own.** Part 1 is behavior-preserving
  against the current triple.
- **Part 2 — Catalog site** (`catalog_site` and the schema, tool, and
  boot-registration sections under it; `website.md`, `web-agent.md`,
  `web-human.md`). A normal service following the platform paradigm: owns a
  `surfaces` Postgres schema, read tools that observe the catalog, mutate tools
  that change it (HTTP-only, internal-gated), web shells, and boot-time
  registration. Most of Part 2 is `spec-leads`.
- **Migration** (`migration`): how the split lands incrementally without
  breaking the import surface every sibling depends on.

The single most important boundary to internalize before reading on:

> **The framework is how tools get exposed; it is not itself a tool host.** It
> has no read tools and no mutate tools of its own, no `pattern_id`, no
> `site_id`, no schema. The catalog *site* is the one place in this repo that
> uses the framework to expose its own tools — `list_surfaces` / `get_surface`
> (read) and `register_surface` / `update_surface` / `deprecate_surface`
> (mutate) — exactly the way `complete`, `models`, and every other service uses
> it. The site is not privileged; it dogfoods the framework.

## what_this_is

`eloquentsurfaces` is a standalone TypeScript library. Eloquent Poll is **prior
art to mine, not a codebase to migrate** (see `reference_codebase`). Some of what
this spec describes already exists there in working form; some of it is new
design that the reference only gestures at. Be honest about which is which,
because it changes how much you can copy versus invent:

- **Already proven in the reference (portable prior art to reimplement):** the
  surface registry, the self-registration barrel, the `Proxy`-based activation
  tracer, the activation event schema + client classification + fingerprinting,
  and the discovery/header surfaces that actually `mount()` (robots.txt, sitemap,
  ratelimit headers, error catalog). These genuinely flow through the spine and
  emit `surface_activation` events today. The library re-implements this
  machinery framework-neutrally; the poll-specific surfaces are *not* carried
  over (see `out_of_scope`) — only the shapes inform the generic versions.
- **New design (greenfield, no equivalent to copy):** the explicit `ToolCall`,
  the `Backend` / `ToolHandler` registry, the `dispatch` that routes a normalized
  call to a handler, and the two reference backend tools — `mirror` ("echo") and
  `llm` ("complete"). In the reference these are **implicit or absent** — the
  main API routes (`/api/poll`, `/api/mcp`) are plain Hono routes mounted
  *outside* the surface tracer, so they emit no activation event today and there
  is no `ToolCall` value anywhere. The library promotes that implicit pattern to
  a first-class, *traced* one. Do not expect to find a working
  `request -> ToolCall -> backend` surface to copy; expect to build it.

The invariant, stated precisely: **an active surface is a thin layer of traced,
pluggable middleware that catches an inbound request.** *Some* surfaces also
normalize that request into a `tool_call` and route it to a backend; *some*
render a discovery document from config with no backend tool; *some* only
decorate the response. They differ in what they catch and what they emit, but
the spine — match, run as traced middleware, emit one activation event when the
surface acts — is identical for every *active* surface. (Declaration-only
surfaces carry metadata only and never enter this path; see `domain_model`. The
tracer is uniform in *how* it emits, not in *whether* it emits: a terminal
surface always emits on match; a pass-through emits only when it acts — see
`tracing_mechanism`.)

```
inbound request  ->  [surface: match + (optional) translate]  ->  (optional) tool call  ->  backend handler  ->  response
                            |
                            +-> activation event (who hit which surface, how, when)
```

The library owns the spine and the telemetry. The host application supplies the
backend handlers and the concrete surfaces. Only surfaces that invoke a tool take
the `tool call -> backend` leg; discovery surfaces render from config and
header/middleware surfaces decorate, both within the surface layer — but all of
them emit the same activation event.

### Why extract it

1. The pattern is reusable across every "eloquent*" property (citations, poll,
   future sites). Each one wants the same fleet of agent-facing surfaces
   (OpenAPI, MCP, llms.txt, A2A card, robots.txt, etc.) pointed at a different
   backend.
2. The discovery/standards surfaces (robots.txt, sitemap, OAuth metadata, MCP
   server card, A2A agent card, RFC 9727 catalog...) are almost entirely
   boilerplate that should be configured, not re-coded per site.
3. We want one consistent telemetry stream — "which surface did this agent use" —
   across all properties, so we can compare what agents actually reach for.

### Explicit non-goals (for now)

- Not multi-language. TypeScript only. The backend it routes to can be anything
  over HTTP, but the library itself is TS.
- Not a replacement for the web framework. It sits on top of Hono (see
  `framework_adapter` for the adapter boundary).
- Not trying to abstract the poll domain. `executePoll`, presets, themes, model
  selection — all of that stays in Eloquent Poll.

# Part 1 — Framework library

## framework_library

**This part has no service identity.** The framework library is pure mechanism:
it is the code every service imports to make its tools discoverable and callable
by agents. It is **stateless** — no Postgres schema, no catalog table, no
persisted rows; it does not "come up" as a container with a `pattern_id` or a
`site_id` of its own. It is never stood up on its own; it has no `/`, no
`/api/*`, no boot sequence. A host process imports it, registers surfaces,
supplies a `Backend`, and calls `mountAll`.

Scope of Part 1 — everything in this list is framework, behavior-preserving
against the current triple, and ships under the dep-free core or its two thin
entry points:

- **Tool registration / wiring** — `registerSurface`, `mountAll`, the
  `SurfaceRouter` / `RequestContext` adapter contract (`framework_adapter`),
  `Backend` / `ToolHandler` / `dispatch` (`domain_model`).
- **Discovery-document generation** — `llms.txt`, OpenAPI (`collectOpenApiPaths`),
  `robots.txt`, `sitemap.xml`, and the `.well-known/*` documents, all rendered
  by ordinary traced surfaces from a `SurfacesConfig` (`package_layout`).
- **A2A / MCP cards** — the agent-card and MCP-server-card surfaces, generated
  from `collectTools()` + config (their route-ownership rule is fixed in
  `a2a_card_ownership`).
- **Auth middleware + key validators + AccountClient** — the platform auth
  module (`spec/auth.md`), exported as `eloquentsurfaces/auth`. Stateless code:
  it talks to *account's* schema over HTTP/SELECT; it owns no schema itself.
- **Logger** — the shared pino logger, exported as `eloquentsurfaces/logger`.
- **Static distribution loading/mounting** — `eloquentsurfaces/static`.
- **HTTP client helpers** — `httpProxyHandler`, the AccountClient HTTP layer,
  outbound `X-Request-Id` propagation.
- **Telemetry** — the `surface_activation` stream, the pluggable
  `TelemetrySink`, classification + fingerprinting (`telemetry`,
  `telemetry_spec_details`).

What Part 1 is **not**: it has no read tool and no mutate tool of its own. The
`mirror` / `llm` reference handlers documented below are the *library protocol*
illustration — sample backend handlers a host could wire — not tools the
framework hosts. The only service in this repo that exposes real tools *through*
the framework is the catalog site (Part 2). Keep that line bright: confusing
"the framework can wire a tool" with "the framework is a tool host" is exactly
the tangle this split removes.

The stable import surface every sibling depends on lives here and **must not
break** across the split (see `migration`): the root export (`.`), `/auth`,
`/hono`, `/static`, and `/logger`. These five subpaths are imported by name
across `lib/*`; the split is re-export-shaped with respect to them.

## two_layers_paradigm

The central design decision: **surfaces and tools are different paradigms, on
opposite sides of the `tool_call` boundary.** Keep them separate. Do not collapse
a tool into a surface.

- A **surface** is pluggable, traced **middleware**. It lives on the request
  side: it catches an inbound request, optionally normalizes it into a
  `tool_call`, and is attributed in the activation stream. "Every *active*
  surface is traced middleware" (see `surface`) applies here.
- A **tool** is a **backend handler** — a `ToolHandler` in `Backend.handlers`.
  It lives on the execution side: it receives a `tool_call` and does the work. It
  has no path matcher, no middleware chain, and is not itself traced; its
  invocation is attributed through the `tool` field on the surface's activation
  event (see `telemetry`).

This separation is the paradigm shift: many surfaces can route to the same tool,
one surface can choose among many tools, and you can swap the entire backend
(in-process tools today, a remote backend server tomorrow via `httpProxyHandler`)
without touching a single surface. Conflating the two would re-couple the
interface layer to the execution layer, which is exactly what this design avoids.

## reference_codebase

When implementing, read these files in the prior Eloquent Poll repo. They are a
working version of the spine described below, just entangled with poll logic.
This is prior art to mine, not code to migrate.

- Registry, mounting, activation proxy, discovery markdown generation:
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/registry.ts`
- Surface self-registration barrel (import-for-side-effect pattern):
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/index.ts`
- Activation event schema, client classification, telemetry middleware:
  `/Users/philipodonnell/Projects/eloquentpoll/src/lib/surface-events.ts`
- App wiring (where surfaces mount relative to routes/middleware):
  `/Users/philipodonnell/Projects/eloquentpoll/src/app.ts`
- The full surface catalog and per-surface design notes:
  `/Users/philipodonnell/Projects/eloquentpoll/dev/SURFACES_NOTES.md`

Representative surfaces, by shape:

- **Declaration-only**, no route, no middleware (just declares it exists, for
  discovery/OpenAPI/MCP listing — see `domain_model` for why this is a distinct
  third category, not a traced surface):
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/canonical_api_surface.ts`,
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/mcp_tool_surface.ts`
- Mounts real routes and renders artifacts (genuinely traced today via the
  activation `Proxy`):
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/static_anonymous_html.ts`
- Pure response-header middleware (mounted via `app.use`, and therefore **not
  individually traced today** — see `tracing_mechanism`):
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/ratelimit_quota_headers_surface.ts`

One structural fact to internalize before mining: in the reference, the
discovery/header surfaces that call `mount()` flow through the activation
`Proxy` and emit events, but the **main API request handling does not**. The
request -> (normalize) -> backend logic lives in plain routes under
`src/routes/*` (`poll.post("/api/poll", ...)`, `mcp.post("/api/mcp", ...)`),
mounted via `app.route(...)` *after* `mountAllSurfaces(app)`, outside the tracer.
There is no `ToolCall` value and no `Backend`/handler registry anywhere — the
reference converges onto direct function imports (`executePoll`). So the
`tool_call` concept, the `Backend`/`ToolHandler` dispatch, and tracing for the
invocation path are **new design** the library introduces, validated against the
*shape* of those routes — not code to lift out. (The poll routes and helpers
themselves are out of scope; see `out_of_scope`.)

## domain_model

Six concepts (surface, tool_call, backend, dispatch, registry, telemetry). Keep
them this small.

### surface

A named, self-describing unit of agent/human-facing exposure. It carries
metadata for discovery, and *may* contribute behavior to the request pipeline.

A surface contributes behavior in exactly one of two ways, plus a third
no-behavior case:

1. **Active surface (has `mount`)** — contributes traced middleware. This is the
   load-bearing case and the rest of this section is about it.
2. **Declaration-only surface (no `mount`)** — carries only `metadata` (+
   optional `tools`/`openapi`) to declare that a capability exists, so it shows
   up in `/api/surfaces`, OpenAPI, MCP listing, and llms.txt. It registers no
   middleware, matches no request, and emits **no** activation event. In the
   reference, `canonical_api_surface` and `mcp_tool_surface` are this: they
   *document* `/api/poll` and the MCP tools, while the actual request handling
   lives in a plain route. This third category is real and the model must name
   it — it is neither traced middleware nor a backend tool, just metadata. Where
   possible, prefer folding a declaration into the `tools`/`openapi`/`metadata`
   of the active surface that actually mounts the route, so a capability is
   described in one place. A free-standing declaration-only surface is allowed
   when no single active surface owns the route (e.g. a route owned by host code
   outside the library).

**For active surfaces: everything on the request side is middleware.** This is
the architectural invariant for the surface layer: an active surface does not
register "routes" as a privileged category separate from "middleware." It
contributes one or more middleware entries, each scoped to a path + method
matcher. A Hono route handler is already terminal middleware, so this costs
nothing and buys uniformity — there is exactly one kind of thing in the
pipeline, and exactly one tracer wrapping all of them. (The execution side —
tools / backend handlers — is a separate paradigm; see `two_layers_paradigm`.
This invariant is about surfaces, not tools.)

Active-surface middleware come in two flavors, but both are traced identically:

- **Terminal** — produces a `Response` and ends the request. Serving
  `/robots.txt`, rendering the A2A agent card, running a poll. Most surfaces.
- **Pass-through** — inspects/mutates and calls `next()`. Stamping RateLimit
  headers, Content-Signal headers, web-bot-auth verification. See
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/ratelimit_quota_headers_surface.ts`.

The reason this matters: the config-driven discovery documents
(robots.txt, sitemap, OAuth/MCP/A2A cards, llms.txt) must NOT be served by some
special "static config" codepath that skips the tracer. They are terminal
middleware like everything else, so a request for `/robots.txt` emits a
`surface_activation` event — same shape, same sink, same dashboard — as any
other active surface. Config supplies the *content* of those documents; it never
changes *how they are served or traced*. (Note: in the reference, discovery
surfaces *are* traced this way, but the main API/MCP routes are **not** —
`tracing_mechanism` covers closing that gap so that a poll and a robots.txt fetch
land in the same stream, which is the target state, not today's behavior.)

Today's shape, which the library should keep almost verbatim:

```20:24:/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/registry.ts
export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
  mount?: (app: Hono) => void;
  openapi?: Record<string, object>;
}
```

```7:18:/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/registry.ts
export interface SurfaceMetadata {
  pattern_id: string;
  category: "standard" | "emerging" | "speculative";
  user_types: SurfaceUserType[];
  description: string;
  /** Short user-story style summary, including why an agent chooses this surface. */
  user_story: string;
  artifacts: string[];
  detection_rule: string;
  /** RFC, SEP, or other standard identifiers (e.g., "RFC 9309", "SEP-1649") */
  standard_refs?: string[];
}
```

Changes for the library:

- `mount` must not take a concrete `Hono` type. It takes a framework-neutral
  `SurfaceRouter` (see `framework_adapter`). This is the one change that breaks the Hono coupling.
- `mount` also receives a `MountContext` (the `Backend` and the resolved
  `SurfacesConfig`) so a surface can reach the tool registry and config without
  importing globals.
- Add an optional `tools?` field so a surface can declare which canonical tools
  it routes to (used for MCP tool listing, OpenAPI generation, and the
  tool-search surface). Today this knowledge is duplicated across
  `src/routes/mcp.ts`, `src/routes/openapi.ts`, and each surface's `artifacts`.
  The library should make tools first-class. **Source-of-truth rule (see
  `backend`):** an *active* tool-routing surface references tools **by name**
  (`tools?: string[]`); the canonical schema for each named tool lives next to
  its handler on the `Backend` (`Backend.descriptors`), so a tool shared by many
  surfaces is described in exactly one place. A free-standing **declaration-only**
  surface — one with no backend handler yet — may instead carry full
  `tools?: ToolDescriptor[]` inline to document a capability; when both exist for
  the same name, the backend descriptor wins. `mountAll` validates that every
  name a surface references resolves to a `Backend.handlers` entry, failing fast
  at mount time.

### surface_factory

Most shipped active surfaces are the **same shape**: a metadata literal, one
`GET` route that builds a document body, stamps a `Content-Type` and a one-day
`Cache-Control`, and an `openapi` stanza that is 90% identical (an
`operationId`, a `summary`, a `description`, `tags: ["Discovery"]`, and a single
`200` response wrapping one content-type). Hand-writing that boilerplate per
module — the `new ... / setHeader / setHeader / text` ceremony plus the nested
`responses` block — is exactly the bulk `documentSurface` removes. This is the
"Category-B" target catalogued in
`lib/polls/dev/SURFACE_TEMPLATIZATION_DESIGN.md`.

`documentSurface(spec)` returns a plain `SurfaceRegistration` — there is no new
runtime type and no new registration path. A surface built by the factory is
indistinguishable from a hand-written twin: it registers via `registerSurface`,
mounts via the same scoped/traced router, contributes the same `openapi`
fragment to `collectOpenApiPaths`, and emits the same `surface_activation`
event. The factory provides the **shape only**; callers keep byte-parity bodies.

What the factory synthesizes from `spec`:

- **The GET route.** `spec.path` is mounted as a single `GET` on the
  `SurfaceRouter` it is handed at mount time. The handler calls `spec.body(cfg,
  ctx)` where `cfg` is `MountContext.config` (so the body reads `cfg.baseUrl` /
  `cfg.serviceName` from the neutral config, never a service-local `config`
  singleton — this is what makes the factory consumable by any host). A `string`
  return is served verbatim via `ctx.text`; any other value is `JSON.stringify`d
  first, matching how the hand-written twins already serialize object bodies.
- **The `Content-Type` header**, set to `spec.contentType`.
- **The `Cache-Control` header**, defaulting to `public, max-age=86400` (the
  value the Category-B modules already share). Pass `spec.cacheControl` to
  override, or `null` to omit the header entirely.
- **The `openapi` stanza.** When `spec.openapi` is already a full
  `Record<string, object>` paths map it is passed through unchanged. When it is
  the `{ operationId, summary, description, responseDescription?, tags? }` form,
  the factory synthesizes `{ [path]: { get: { operationId, summary, description,
  tags, responses: { "200": { description, content: { [contentType]: { schema }
  }}}}}}`. `tags` defaults to `["Discovery"]`; the `200` description defaults to
  the operation `summary`; the response `schema` is `{ type: "string" }` for
  text/xml content-types and `{ type: "object" }` otherwise.

`spec.metadata` is passed through **verbatim** — the factory never rewrites
`pattern_id` or any other metadata field, because tests, `/api/surfaces`, and
llms.txt content assert exact ids. Migrating a module onto the factory is a
shape change, not an identity change.

The signature reserves an `extraRoutes(router, cfg)` hook for the handful of
Category-B modules that carry a second endpoint alongside the templated one; it
runs after the primary GET is mounted, against the same scoped router and
config. The single-route core is what ships now; the multi-route modules adopt
the hook in a later migration batch.

`documentSurface` lives in `src/surfaces/factory.ts` and is exported from the
package root (`eloquentsurfaces`) alongside `builtinSurfaces`, so any service
can import it without depending on a framework — it imports only the neutral
`types.ts` contract, consistent with the dependency-free core rule.

### tool_call

This is the concept that is implicit today and should become explicit. When a
surface catches a request, it produces a `ToolCall`: a backend-agnostic,
transport-agnostic description of intent.

```ts
export interface ToolCall<TArgs = unknown> {
  /** Canonical tool name, e.g. "poll_question", "get_balance". */
  tool: string;
  /** Validated, normalized arguments for the tool. */
  args: TArgs;
  /** Which surface produced this call (carried into telemetry + backend). */
  surface_id: string;
  /** Auth/identity for this call. Defaults to `ctx.principal`, which the library
   *  resolves once per request via the pluggable `resolvePrincipal` hook (see
   *  `framework_adapter`); a surface may override it before dispatching. */
  principal: Principal;
  /** Request-scoped id for correlation across logs. */
  request_id: string;
}
```

The point: a surface that invokes a tool is `(request) => ToolCall`, and the
backend is `(ToolCall) => result`. (Surfaces that render a document from config
or only decorate the response produce no tool call at all — see
`two_layers_paradigm`.) `ToolCall` is a **new** value the library introduces. The
reference has nothing equivalent — its request handlers converge directly onto
imported functions, with no transport-agnostic call object in between and no
backend registry to route through. Introducing `ToolCall` as the convergence
target (instead of a direct import) and the dispatch that routes it (see
`dispatch`) is the core new mechanism, not an extraction.

### backend

The library does not know what a poll is. It routes `ToolCall`s to a registered
backend handler:

```ts
export type ToolHandler<TArgs = unknown, TResult = unknown> =
  (call: ToolCall<TArgs>, ctx: RequestContext) => Promise<TResult>;

export interface Backend {
  /** Map of tool name -> handler. Handlers return plain data, never a Response —
   *  the backend stays transport-agnostic. */
  handlers: Record<string, ToolHandler>;
  /** Canonical tool schemas, co-located with their handlers. Source of truth for
   *  `collectTools()`, MCP listing, and OpenAPI. Keyed by the same tool name. */
  descriptors?: Record<string, ToolDescriptor>;
}
```

A handler returns plain data; it does **not** build an HTTP `Response`. Turning a
result into a response is a transport concern and therefore lives on the request
side (see `dispatch`): by default the library serializes the result as JSON 200,
a surface may present it itself, or the host may supply request-side `presenters`
keyed by tool name (see `public_api_sketch`). Any thrown error is routed through
`commonErrorHandler` (see `error_handling`). The exact control flow — who builds
the `ToolCall`, who calls the handler, who serializes — is defined in `dispatch`
below; it is the single most important new mechanism in the library, so it gets
its own contract rather than a sentence here.

This is a deliberate change from an earlier draft that put a `present(...) =>
Response` on `Backend`: that re-coupled the execution layer to HTTP, which
contradicts "`ToolCall` is transport-agnostic" and the remote-backend story
(`httpProxyHandler`). Presentation stays on the request side; the backend only
produces data.

As an illustration of how a host *would* wire this (not code that exists today):
an Eloquent Poll backend would be a thin object whose `poll_question` handler
calls `executePoll(...)` from
`/Users/philipodonnell/Projects/eloquentpoll/src/lib/poll-service.ts`, whose
`get_balance` handler calls the Stripe balance helper, and so on. The `surface`
tag that `PollServiceInput` already requires would be populated from
`ToolCall.surface_id` — that tracking field already exists on the backend input;
the library just formalizes who sets it.

"Routes to some backend server" is satisfied two ways:
1. In-process handler (current Eloquent Poll model — `executePoll` runs in the
   same process).
2. Remote proxy handler — a `ToolHandler` that forwards the `ToolCall` to an
   HTTP backend. The library should ship one generic `httpProxyHandler({ baseUrl,
   auth })` so a surface can route to a separate backend service with no custom
   code. This is what makes "separate module pointed at some backend server"
   real.

The library takes a `Backend` object that maps tool names to handlers. The host
supplies this implementation — a simple backend might return mock/hallucinated
responses, while a production backend implements real domain logic.

### dispatch

This is the new mechanism that connects the two layers, and the part with no
prior art in the reference, so it gets a concrete contract. Dispatch is a library
helper a surface calls from inside its mounted middleware — not a hidden
framework hook. The surface stays in control of matching and normalization; the
library owns the leg from `ToolCall` to `Response`.

```ts
// available on RequestContext (see framework_adapter)
dispatch<T = unknown>(call: ToolCall): Promise<DispatchResult<T>>;
```

The library-owned sequence when a surface calls `ctx.dispatch(call)`:

1. **Resolve.** Look up `backend.handlers[call.tool]`. If absent, **throw**
   `ToolNotFoundError` (the surface chose `call.tool`, not the client, so this is
   a server-side `500` / `outcome: "error"` by default). `dispatch` never returns
   a half-populated result on failure; it throws a typed error (see the error
   taxonomy in `error_handling`) which the traced wrapper maps via
   `commonErrorHandler` — the surface does not hand-roll this.
2. **Record intent.** Stamp `call.tool` into request scope (`ctx.set("tool",
   call.tool)`) so the activation middleware can read it back and populate
   `event.tool`. This is *how* the `tool` field reaches telemetry — surfaces
   never write the event directly.
3. **Invoke.** Call `handler(call, ctx)`. A throw propagates as a typed error;
   the traced wrapper (not an app-edge handler) catches it, maps it through
   `commonErrorHandler`, and sets `outcome` (`error`/`rejected`) so the failure
   stays attributable in the activation event (see `tracing_mechanism` for the
   ordering this requires).
4. **Present.** On success, build the `Response` on the request side: if the host
   supplied a `presenters[call.tool]`, use it; otherwise serialize the result as
   JSON 200. (The backend never builds the `Response`; see `backend`.)

Who builds the `ToolCall` and who writes the `Response`:

- The **surface** builds the `ToolCall` (it owns args validation, principal
  resolution, and choosing `call.tool`) and decides whether to delegate. Two
  modes, pick per surface:
  - **Delegated presentation (default):** the surface `return`s the
    `DispatchResult.response` produced in step 4. Simplest path; the library
    serialized for it.
  - **Surface-presented:** the surface reads `DispatchResult.result` and
    constructs its own `Response` from the raw result — e.g. to add headers or
    pick a content type. This is the "a surface can override the response" case,
    now made explicit instead of ambiguous. (No `{ present: false }` flag — a
    surface that wants control simply ignores `.response` and uses `.result`.)
- A surface that produces **no** tool call (discovery/header) never calls
  `dispatch`; it returns its own `Response` (terminal) or calls `next()`
  (pass-through). Those still emit an activation event with `tool` unset.

```ts
export interface DispatchResult<T = unknown> {
  tool: string;
  result: T;
  /** Pre-built JSON/presenter Response per step 4; return it as-is, or ignore it
   *  and build your own from `result`. Only present on the success path —
   *  failures throw (step 1/3), they do not produce a DispatchResult. */
  response: Response;
}
```

This keeps the contract single-owner: surfaces own match + normalize +
(optionally) present; the library owns resolve + invoke + error mapping + the
`tool` telemetry tag. There is no path where a tool runs without the activation
event seeing its name, and no path where an error escapes `commonErrorHandler`.

### registry

Owns the set of surfaces and the lifecycle. Reimplement these functions based on
`src/surfaces/registry.ts`, dropping the Hono types:

- `registerSurface(reg)` — with the same dev/test re-registration escape hatch
  (`VITEST` guard) it has today.
- `listSurfaces()` — metadata for the `/api/surfaces` catalog endpoint.
- `collectOpenApiPaths()` — merge each surface's `openapi` fragment.
- `collectTools()` — NEW: gather canonical tool descriptors for MCP/tool-search,
  reading `Backend.descriptors` as the source of truth and falling back to inline
  descriptors on declaration-only surfaces (see `backend`); de-duped by tool name.
- `generateSurfacesMarkdown()` — the llms.txt catalog section generator.
- `mountAll(router, { backend, config, telemetry, enable?, resolvePrincipal?,
  presenters? })` — replaces `mountAllSurfaces(app)`. It threads `config` into
  every surface's `MountContext`, applies the `enable` allowlist, validates that
  surface-referenced tool names exist in `backend.handlers`, and wires the
  principal resolver and presenters. See `public_api_sketch`.

### telemetry

The activation event stream. This is the "logging to tell which one triggered
which surface" requirement, and it already exists in good shape at
`/Users/philipodonnell/Projects/eloquentpoll/src/lib/surface-events.ts`. Keep
the event schema essentially as-is:

```13:29:/Users/philipodonnell/Projects/eloquentpoll/src/lib/surface-events.ts
export interface SurfaceActivationEvent {
  timestamp: string;
  event: "surface_activation";
  request_id: string;
  surface_id: string;
  surface_category: string;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  client_ip: string;
  client_type: ClientType;
  client_pattern?: string;
  user_agent: string;
  user_id?: string;
  visitor_fingerprint: string;
}
```

Additions for the tool-call framing and the uniform middleware model:
- `tool?: string` — which canonical tool the surface produced (null for
  pass-through surfaces that only mutate the response and for document-only
  surfaces like robots.txt that have no tool). **How it is set:** the surface
  never writes the event; `ctx.dispatch` stamps the tool name into request scope
  (see `dispatch` step 2) and the activation middleware reads it back when it
  emits. A surface that calls no tool leaves it unset.
- `surface_role: "terminal" | "passthrough"` — so the stream distinguishes "this
  surface served/handled the request" from "this surface decorated a request that
  another surface handled." Both still emit (a pass-through only when it acts —
  see `tracing_mechanism`), so a single request can produce several events
  sharing one `request_id`.
- `outcome?: "ok" | "error" | "rejected"` — coarse result class. **`rejected` =
  client/4xx** (validation, unauthorized, tool-not-found surfaced to a client);
  **`error` = server/5xx** (handler throw, backend failure). Set explicitly by
  `commonErrorHandler` on the error paths (see `dispatch` and the error taxonomy
  in `error_handling`); otherwise derived from `status`. Because errors must
  populate this *before* the response leaves the surface, error mapping happens
  inside the traced wrapper, not at the app edge — see `tracing_mechanism`.
- `site_id?: string` — per-property identity for the unified cross-site stream.
  Populated by the telemetry layer from `SurfacesConfig.serviceName` (or an
  explicit `siteId` override); surfaces never set it. Ships now (see
  `telemetry_spec_details`).

The sink must be pluggable. Today `emitSurfaceEvent` hardcodes `console.log`.
The library takes a `TelemetrySink` (`(event) => void`) so a host can fan out to
console, Axiom, PostHog, etc. Default sink = JSON-to-stdout (unchanged behavior).

Keep `classifyUserAgent`, `computeVisitorFingerprint`, and `generateRequestId`
in the library and export all three — they are generic and already
framework-free. `client_ip` is **not** framework-free (the reference reads it via
`getClientIp`, which inspects proxy headers on the framework context); it is
therefore sourced from `ctx.clientIp` on the framework-neutral `RequestContext`,
which the adapter populates (see `framework_adapter`). `event.user_id` is
likewise derived from `ctx.principal.id`, not read directly from the framework.

## tracing_mechanism

The current registry wraps the app in a `Proxy` so that every route a surface
registers automatically gets the activation middleware prepended, without each
surface having to opt in. See `createActivationProxy` and `mountAllSurfaces` in
`/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/registry.ts`. (The
reference Proxy also re-registers `app.route(...)` sub-apps so sub-mounted routes
emit; the library drops `route()` from the surface contract entirely — see
`framework_adapter` — so this piece of the reference does not carry over.)

This is the mechanism that guarantees consistent tracing.
Because `surface` makes *every active surface* traced middleware (terminal route
handlers and pass-through `use` middleware alike), the tracer wraps a single
uniform primitive. The library must preserve and extend this guarantee to cover both
flavors:

> Every middleware a surface contributes — whether it terminates the request
> (serve a document, run a tool) or passes through (mutate headers) — is wrapped
> by the tracer. The tracer is uniform in *how* it emits (one event, tagged with
> that surface's id, from a `finally`); it is not uniform in *whether* it emits.
> A terminal surface emits whenever it matches (matching means handling). A
> pass-through emits only when it *acts* on the request — and "acted" is detected
> automatically (the wrapper diffs response status/headers across `next()`), so
> the common header-stamping case needs no per-surface boilerplate. No document
> or response is served by any path the tracer does not see.

This is an honest narrowing of an earlier draft that promised "exactly one event
per wrapped middleware, always." That over-claimed: a broadly-scoped pass-through
(`use("*", ...)`) matches nearly every request but acts on few, so emitting on
match alone floods the stream (see edge cases). The real guarantee is "uniform
tracer, emit-when-acted," not "emit-on-match-always."

Concretely the wrapper must intercept both registration channels on
`SurfaceRouter`:
- the HTTP-verb methods (`get`/`post`/...), which today the Proxy already covers;
- `use(path, mw)` for pass-through middleware, which the current Proxy does
  **not** wrap (the rate-limit-header and content-signal surfaces use `app.use`
  and therefore are not individually attributed today). Closing this gap is part
  of the point: pass-through surfaces become traceable too.

**The tracer must emit on errors, not just success — and it must map the error
itself.** The reference middleware does `await next(); emit(...)`
(`surface-events.ts`), so a throw skips emission entirely — error activations are
*not* recorded today. The library's wrapper must be:

```ts
try {
  await next();
} catch (err) {
  const resp = commonErrorHandler(err, ctx); // maps typed error -> status + outcome + problem+json
  ctx.setResponse(resp);                     // response is now correct; do NOT rethrow
} finally {
  emit(/* reads correct status / outcome / tool from request scope */);
}
```

The `catch` is load-bearing: error mapping happens **inside the per-surface
wrapper**, not at an app-edge `onError`. If it lived at the edge (as the
reference's `app.onError` does), it would run *after* this `finally` has already
emitted, so the event would carry the pre-error default status (`200`/`404`)
instead of the mapped `4xx`/`5xx`. Mapping in the wrapper guarantees `status` and
`outcome` are set before emission. This is a behavior change from the reference
and is required for the `outcome` field to mean anything (see `telemetry`,
`dispatch`, and the error taxonomy in `error_handling`). An app-edge handler may
still exist as a last-resort net for throws that escape the surface layer
entirely, but it is not where surface activations get their outcome.

Two edge cases to handle:
- Pass-through scope flooding. A broadly-matched pass-through (e.g. the
  content-signal surface uses `app.use("*", ...)`) would, under naive "one event
  per matched request," emit a `surface_activation` for *every* request to the
  whole app — static assets, health checks, everything — drowning the stream.
  Rule: **a pass-through surface emits only when it actually acts** — i.e. when
  its middleware mutates the response (sets a header) or otherwise does work on
  that request, not merely because its path pattern matched and it called
  `next()`. **The wrapper detects "acted" automatically** by snapshotting the
  response status and header keys before `next()` and diffing afterward; if the
  pass-through changed either, it acted and the event emits. This covers the real
  surfaces (`ratelimit_quota_headers_surface`, `content_signal_http_header_surface`
  both stamp headers) with **no per-surface boilerplate**. For the rare
  pass-through that acts without mutating the response, an explicit
  `ctx.markActivated()` override forces emission. Terminal surfaces always emit
  (matching means handling). This keeps the intended trace — `/api/poll` passing
  the rate-limit-header surface then terminating in the poll surface emits two
  events sharing one `request_id` — without turning a `*` matcher into per-request
  spam.
- One event per surface per request (never more), keyed by `surface_id` +
  `request_id`, so a surface that matches twice in one request is not
  double-counted.

(`route(...)` sub-router tracing is **not** a core concern in v1: `route()` was
dropped from `SurfaceRouter` — see `framework_adapter` — because no shipped
surface needs sub-routers and a framework-neutral surface has no way to construct
one. If a host mounts sub-apps in its own framework code outside the surface
layer, tracing those is the host/adapter's problem, not the core contract.)

### failure_detail_logging

At the tracer error funnel — the `catch` blocks in `traceTerminal` and
`tracePassthrough` — AFTER `commonErrorHandler(err, ctx)` runs (so `outcome` is
set on the context), the tracer emits ONE structured log line to journald for
every thrown surface or tool failure. This is a platform capability: every host
service that routes through `mountAll` gets failure-detail logging for free without
touching its own code.

**Contract:**
- **Level:** `error` when `outcome === "error"` (5xx / server fault); `warn` when
  `outcome === "rejected"` (4xx / client fault). Both values come from `classify()`
  in `errors.ts` via `commonErrorHandler`.
- **Message:** the static string `"surface failure"`.
- **Fields** (same names as the `surface_activation` telemetry event):
  - `surface_id` — `meta.pattern_id`
  - `request_id` — `ctx.get<string>("requestId")` (may be undefined on very early
    failures; include when present, omit when absent)
  - `tool` — `ctx.get<string>("tool")` (undefined for non-tool surfaces; omit
    when absent)
  - `error_name` — `err instanceof Error ? err.name : "Error"`
  - `error_message` — `err instanceof Error ? err.message : String(err)`
  - `error_stack` — `err instanceof Error ? err.stack : undefined`
- **Logger:** carried as an optional `logger?: Logger` on the `TraceServices`
  interface (imported from `./logger.js`). When `TraceServices.logger` is
  undefined, the tracer logs nothing and does not throw — the field is intentionally
  optional so existing mount callers and tests work unchanged.
- **No duplication:** a single shared helper `logFailure(meta, err, ctx, services)`
  is called from both `traceTerminal` and `tracePassthrough` catch blocks so the
  two paths stay identical. The helper is an internal function, not exported.

**Wiring:**
- `TraceServices` gains `logger?: Logger` (import from `./logger.js`).
- `mountAll` in `registry.ts` accepts an optional `logger` on `MountAllOptions`
  (non-breaking — defaults to `undefined`) and threads it into the `TraceServices`
  object it builds.
- The surfaces package's own standalone server (`src/service.ts`) passes its
  `createLogger({ service: "surfaces" })` logger into `mountAll` so the
  capability is live end-to-end for the surfaces site itself.
- Host service wiring (lib/account, lib/jobs, etc.) is a separate per-service
  follow-on; each host service must pass its own logger into `mountAll` to enable
  failure-detail logging for its surfaces.

**What is NOT changed:**
- `commonErrorHandler` mapping is unchanged; error taxonomy and RFC 9457 body
  shape are untouched.
- The `emitOnce` / `TelemetrySink` path is unchanged; the log line is in addition
  to the telemetry event, not a replacement.
- `MountAllOptions` callers that do not supply `logger` continue to receive a
  `TraceServices` with `logger: undefined` and no log lines are emitted.

## public_api_sketch

```ts
// eloquentsurfaces

export interface SurfaceMetadata { /* see surface, unchanged */ }
export interface ToolDescriptor { name: string; description: string; inputSchema: object; outputSchema?: object; annotations?: ToolAnnotations; }
export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
  // Active tool-routing surfaces reference tools BY NAME; the canonical schema
  // lives on Backend.descriptors (source of truth, see `backend`). A declaration-
  // only surface with no backend handler yet may instead carry full descriptors
  // inline to document a capability. mountAll validates names against handlers.
  tools?: string[] | ToolDescriptor[];
  openapi?: Record<string, object>;
  // `mountCtx` is the mount-TIME context (Backend + config); distinct from the
  // request-TIME RequestContext passed to handlers. Different objects, so they
  // get different names to avoid the `ctx` collision.
  mount?: (router: SurfaceRouter, mountCtx: MountContext) => void;
}

// Supporting types referenced above and throughout
export interface Principal { kind: "anonymous" | "user" | "agent"; id?: string; scopes?: string[]; }
export interface MountContext { backend: Backend; config: SurfacesConfig; }       // handed to each surface's mount()
// ToolCall, DispatchResult, Backend, ToolHandler: see domain_model + dispatch.
// RequestContext (incl. dispatch(), fail(), set/get, clientIp, principal): see framework_adapter.
export interface SurfacesConfig {
  serviceName: string;        // also the default site_id
  baseUrl: string;
  contact?: string;
  authServer?: string;
  siteId?: string;            // explicit override for the telemetry site_id
  enable?: string[];          // allowlist of surface pattern_ids to mount; default = all registered
  /* + per-surface content overrides */
}
export interface ToolAnnotations { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; }
export interface ClientClassification { type: "bot" | "agent" | "browser" | "unknown"; matched_pattern?: string; }

// Library error taxonomy — what commonErrorHandler maps. rejected = client/4xx,
// error = server/5xx (see telemetry `outcome` + error_handling).
export class ValidationError extends Error {}    // -> 400, rejected
export class UnauthorizedError extends Error {}   // -> 401, rejected
export class ToolNotFoundError extends Error {}   // -> 500, error (surface chose the tool)
export class BackendError extends Error {}        // -> 5xx, error

export function registerSurface(reg: SurfaceRegistration): void;
export function listSurfaces(): SurfaceMetadata[];
export function collectOpenApiPaths(): Record<string, object>;
export function collectTools(): ToolDescriptor[];                                  // reads Backend.descriptors + inline fallbacks
export function generateSurfacesMarkdown(): string;

// Library-shipped surfaces are an EXPLICIT array, not import-for-side-effect, so
// mounting order is deterministic and `enable` can filter them. The host spreads
// these alongside its own registrations.
export const builtinSurfaces: SurfaceRegistration[];

// documentSurface — factory for the "Category-B" surface shape: a metadata
// literal + one GET route serving a document with a fixed content-type and a
// default 1-day cache TTL + the near-identical OpenAPI Discovery stanza. It
// synthesizes the repeated shape so a caller supplies only the genuinely unique
// parts (its metadata, the served path, the content-type, the body builder, and
// three openapi strings). Returns a plain SurfaceRegistration identical in shape
// to the hand-written twins, so a migrated module is behaviorally identical.
// Framework-neutral: the body builder reads `cfg.baseUrl`/`cfg.serviceName` from
// the MountContext config, NEVER a service-local config singleton, so any host
// can consume it. See `surface_factory`.
export interface DocumentSurfaceSpec {
  metadata: SurfaceMetadata;                 // passed through verbatim — no id/metadata rewriting
  path: string;                              // single served path, e.g. "/.well-known/api-catalog"
  contentType: string;                       // response media type, e.g. "application/linkset+json"
  cacheControl?: string | null;              // default "public, max-age=86400"; null omits the header
  // Builds the body from mount config + the live request. A string is served
  // verbatim; any other value is JSON.stringify'd. `cfg` is MountContext.config.
  body: (cfg: SurfacesConfig, ctx: RequestContext) => unknown;
  // Either a ready openapi map (passed through), or the fields the factory needs
  // to synthesize the canonical Discovery stanza (the 90%-identical case).
  openapi:
    | Record<string, object>
    | { operationId: string; summary: string; description: string; responseDescription?: string; tags?: string[] };
  // Reserved escape hatch for the ~5 Category-B modules with a second endpoint.
  // Runs after the primary GET is mounted, against the same scoped router/config.
  extraRoutes?: (router: SurfaceRouter, cfg: SurfacesConfig) => void;
}
export function documentSurface(spec: DocumentSurfaceSpec): SurfaceRegistration;

export interface MountAllOptions {
  backend: Backend;
  config: SurfacesConfig;                                                          // threaded into every MountContext
  telemetry?: TelemetrySink;
  enable?: string[];                                                               // overrides SurfacesConfig.enable if set
  resolvePrincipal?: (ctx: RequestContext) => Promise<Principal>;                  // default: () => ({ kind: "anonymous" })
  presenters?: Record<string, (result: unknown, ctx: RequestContext) => Response>; // request-side, per-tool presentation
}
export function mountAll(router: SurfaceRouter, opts: MountAllOptions): void;

// Telemetry
export type TelemetrySink = (event: SurfaceActivationEvent) => void;
export function classifyUserAgent(ua: string): ClientClassification;
export function computeVisitorFingerprint(ip: string, ua: string): string;
export function generateRequestId(): string;                                       // exported; adapter assigns if absent

// Backend helpers
export function httpProxyHandler(opts: { baseUrl: string; auth?: AuthConfig }): ToolHandler;

// Remote-backend auth. Bearer is enough for v1; shaped so mTLS / signed-request
// can be added without a breaking change (see open_questions).
export interface AuthConfig { kind: "none" | "bearer"; token?: string; }

// Shared error handling
export function commonErrorHandler(err: unknown, ctx: RequestContext): Response;   // maps the error taxonomy -> RFC 9457 problem+json + outcome

// Framework adapter entry point. The core (everything above) imports no framework
// and stays dep-free. Hono appears only in adapters.

// eloquentsurfaces/hono
export function honoAdapter(app: Hono): SurfaceRouter;
```

## package_layout

```
eloquentsurfaces/
  package.json            # name: eloquentsurfaces, type: module, exports map
  src/
    index.ts              # core public API (no framework deps)
    registry.ts           # patterned on src/surfaces/registry.ts (Hono types removed)
    telemetry.ts          # patterned on src/lib/surface-events.ts (pluggable sink + try/finally emit)
    tool-call.ts          # ToolCall, DispatchResult, Backend, ToolHandler, dispatch, httpProxyHandler
    types.ts              # SurfaceMetadata, ToolDescriptor, RequestContext, etc.
    adapters/
      hono.ts             # honoAdapter — the only place Hono is imported; maps Hono Context -> RequestContext
    surfaces/
      # Generic, backend-agnostic surfaces shipped with the library.
      # These are config-PARAMETERIZED middleware, not a static config codepath:
      # each is a real active Surface with a mount() that registers a terminal
      # middleware, so each is traced like every other active surface. They use
      # the framework-neutral RequestContext, never Hono's Context directly.
      # Collected into the exported `builtinSurfaces` array (NOT registered via
      # import-for-side-effect) so mount order is deterministic and `enable` can
      # filter them.
      index.ts                # export const builtinSurfaces: SurfaceRegistration[]
      factory.ts              # documentSurface — the Category-B surface factory (see surface_factory)
      robots_txt.ts
      sitemap_xml.ts
      oauth_discovery.ts
      api_catalog.ts          # RFC 9727
      mcp_server_card.ts
      a2a_agent_card.ts
      llms_txt.ts             # body generated from registry + config
      link_headers.ts
      ...
  test/
```

The `exports` map exposes two entry points: the core (`.`, framework-free) and
`./hono` (the adapter). Hono is a dependency only of the latter.

The split that matters: **core (`src/index.ts` + registry + telemetry +
tool-call + types) has zero framework dependencies.** Hono appears only under
`adapters/`. The shipped surfaces in `src/surfaces/` are part of the core and
therefore use the framework-neutral `RequestContext`, not Hono's `Context` (see
`framework_adapter` for why that decision is load-bearing). This keeps the door
open for an Express/Fetch/Node-http adapter later without touching the core or the
surfaces.

The library-provided discovery surfaces are the load-bearing point for the
consistent-tracing requirement. They are configured by data — a `SurfacesConfig` supplies the
service name, base URL, contact, auth server, etc. — but they are *implemented as
ordinary surfaces with a `mount`*, and serving each document runs through the
same traced middleware pipeline as everything else. There is deliberately no
"serve static config" fast path. Two consequences:

1. Turning on robots.txt + sitemap + OAuth discovery + MCP card + A2A card is a
   config call — register `builtinSurfaces` and pass `enable: [...]` (the
   allowlist of `pattern_id`s, default = all) plus the config object — not
   file-copying.
2. A request to `/robots.txt` or `/.well-known/agent.json` emits a
   `surface_activation` event with `surface_id`, `client_type`, latency, and
   fingerprint — so "which agents fetch our discovery documents, and how often"
   shows up in the same stream and the same dashboard as tool usage. That cross-
   cutting visibility is the whole reason to make them middleware rather than
   bolting them on as static files behind a `serveStatic`.

So the config object configures *content*; the surface/middleware/tracer spine
governs *delivery and attribution*, uniformly.

## error_handling

Error handling spans the request and backend layers via shared library code:
- a **typed error taxonomy** the library throws and recognizes (see
  `public_api_sketch`): `ValidationError` (400, `rejected`), `UnauthorizedError`
  (401, `rejected`), `ToolNotFoundError` (500, `error` — the surface chose the
  tool, not the client), and `BackendError` (5xx, `error`). The
  `rejected`/`error` split is exactly the `outcome` split (client/4xx vs
  server/5xx) so telemetry and HTTP status never disagree;
- a **shared library function** (`commonErrorHandler(err, ctx)`) maps any of
  those (and falls back to a generic 500 for unknown throws) to a consistent body
  — RFC 9457 `application/problem+json` with stable `type` URIs, matching the
  `machine_readable_recovery_guidance` surface in the reference codebase at
  `/Users/philipodonnell/Projects/eloquentpoll/src/surfaces/machine_readable_recovery_guidance.ts`
  — and sets `outcome` on request scope as a side effect;
- any middleware/surface **delegates to it** instead of hand-rolling error
  shapes, e.g. exposed as `ctx.fail(err)` on `RequestContext` so a surface never
  constructs an ad-hoc error;
- the per-surface **traced wrapper calls `commonErrorHandler` in its `catch`**
  (see `tracing_mechanism`), so mapped errors are attributable *before* emission
  — this is where outcome is set, not at the app edge. An app-edge handler may
  still exist as a last-resort net for throws that escape the surface layer, but
  it is not the primary path.

## out_of_scope

`eloquentsurfaces` is generic. Anything poll-specific belongs to the host
application, not the library. In the reference repo these are the things that are
app logic and must NOT be pulled into the library design:

- `executePoll` and everything under `src/lib/poll-service.ts`,
  `src/lib/dial/*`, `src/lib/model-*` — pure poll domain logic.
- The concrete `Backend` object that maps `poll_question` / `get_poll_result` /
  `get_balance` / `quick_poll_free` to poll logic. The library defines the
  `Backend` interface; the host supplies the implementation.
- Surfaces whose request->tool-call translation is poll-specific:
  `zero_context_invocation.ts`, `cost_aware_invocation.ts`,
  `behavioral_profile_risk_posture.ts`, `speculative_execution_dry_run.ts`,
  `intent_signature_matching.ts`, the Stripe / x402 / SIWE payment surfaces, etc.
  These are examples of how a host writes a surface against the library, not part
  of the library.
- Site-specific HTML rendering such as `static_anonymous_html.ts`.

Note that `free_unauthenticated_quick_poll.ts` is **not** in this list, despite
its name. The poll-specific parts of it (theme/model selection, `executePoll`)
are out of scope, but the *shape* it represents is generic and applies to any
surface. An unauthenticated, anonymous-principal request whose backend uses
rate-limited free models is a reusable posture a surface can adopt, not a
poll-specific feature.

How a host wires it up: import `eloquentsurfaces`, register `builtinSurfaces` and
its own surfaces via `registerSurface`, implement a `Backend` (handlers +
descriptors), and call `mountAll(honoAdapter(app), { backend, config, telemetry,
enable, resolvePrincipal })`.

## framework_adapter

The contract the core needs from a framework. Deliberately tiny — it is the
subset of Hono that `mount` implementations actually use today (`get/post/...`
and `use`). `route()` is intentionally **not** in the contract (see below).

```ts
export type Handler = (ctx: RequestContext) => Response | Promise<Response>;
export type Middleware = (ctx: RequestContext, next: () => Promise<void>) => Promise<void>;

export interface SurfaceRouter {
  get(path: string, ...h: Handler[]): void;
  post(path: string, ...h: Handler[]): void;
  put(path: string, ...h: Handler[]): void;
  delete(path: string, ...h: Handler[]): void;
  patch(path: string, ...h: Handler[]): void;
  options(path: string, ...h: Handler[]): void;
  use(path: string, mw: Middleware): void;
}
```

**`route()` was dropped from v1.** An earlier draft included
`route(basePath, sub: SurfaceRouter)`, but (a) no library-shipped surface needs a
sub-router — they all register one or more `get()`/`use()` entries — and (b) a
framework-neutral surface has no way to *construct* a `SurfaceRouter` to pass in
(there is no neutral sub-router factory, and the reference's `route()` tracing
reads Hono's internal `subApp.routes`, which the abstraction can't expose).
Keeping a method on the contract that surfaces can't portably call would make the
"everything is traced middleware" invariant unenforceable. If a host needs
sub-apps it composes them in its own framework code, outside the surface layer.

The adapter is where the tracing wrapper lives, and per `tracing_mechanism` it
must wrap *both* the verb methods and `use` so terminal and pass-through
middleware are attributed identically. The verb methods and `use` are the same
primitive to the tracer; the only difference is whether the wrapped middleware
calls `next()`. There is no unwrapped registration path exposed to surfaces —
that is what makes the "everything is traced middleware" invariant enforceable
rather than aspirational.

`RequestContext` is a small framework-neutral **interface** (not Hono's
`Context`) exposing only the slice surfaces use: method, path, headers, query,
body access, `set/get` for request-scoped values (request_id, tool),
response header mutation, a `json()/text()/html()` responder, `fail(err)` (the
shared error helper from `error_handling`), `dispatch(call)` (the
`ToolCall` -> backend leg from `dispatch`), `markActivated()` (force a
pass-through to emit; see `tracing_mechanism`), and two adapter-populated reads
that are **not** framework-free and therefore cannot be derived in the core:
- `clientIp: string` — the adapter resolves it (proxy headers etc.), replacing
  the reference's `getClientIp`; telemetry reads `client_ip` from here.
- `principal: Principal` — resolved once per request by the library via the
  `resolvePrincipal` hook (default anonymous), so surfaces read identity instead
  of hand-rolling auth; `event.user_id` is derived from `principal.id`.

`honoAdapter` constructs a `RequestContext` backed by Hono's `Context`. Because
surfaces only use this small slice, the adapter is straightforward to write and
verify against the existing surface files.

**Decision (resolved, was previously open):** `RequestContext` is a thin
abstract interface, *not* Hono's `Context`, even for v1. The earlier draft
floated "just standardize on Hono's `Context` for v1," but that cannot coexist
with two invariants this spec relies on: (a) the core and the library-shipped
surfaces have zero framework dependency (`package_layout`), and (b) surfaces are
framework-neutral middleware. If `RequestContext` were Hono's `Context`, every
shipped surface in `src/surfaces/` would import Hono and the core would no longer
be dep-free. The slice surfaces actually use is tiny (the bullet above), so the
wrapper is cheap — that cost is the price of the dep-free-core invariant, and it
is worth paying now rather than churning every surface later. `SurfaceRouter` is
abstracted for the same reason. Only the `adapters/` and `reference/` entry
points import Hono.

## a2a_card_ownership

**Resolves trinity `lib/surfaces D1`: the `/.well-known/agent.json` route is
shadowed (card vs delegation surface).** `spec-leads` — this fixes an
ambiguity that exists in today's src.

### The collision today

Two framework surfaces both register `GET /.well-known/agent.json`:

- `a2a_agent_card` (category `emerging`, document surface) — `mount()` registers
  `GET /.well-known/agent.json` *and* the `GET /.well-known/agent-card.json`
  alias, serving an A2A **card**: name, description, capabilities, auth schemes,
  I/O modes, and a `skills[]` array built from `collectTools()`. It owns no other
  route.
- `a2a_delegation_surface` (category `standard`, routing surface) — `mount()`
  registers `GET /.well-known/agent.json` (a near-identical card, but with a
  delegation-flavored `description`) *and* the unique
  `POST /api/a2a/tasks/send` task-execution endpoint.

In the shipped `builtinSurfaces` array, `a2a_agent_card` registers at index 5
and `a2a_delegation_surface` registers later (Batch 3). Hono's last-registration-
wins routing means **the delegation surface's card body is what actually serves**
at `/.well-known/agent.json`, while the catalog presents `a2a_agent_card` as the
card authority. Two surfaces claim one route; which representation wins is an
accident of array order, and the two emit confusable `surface_activation` events
for the same GET. That is the D1 discrepancy.

### Resolution (decision)

**One route, one owner, one representation, split responsibilities:**

1. **`a2a_delegation_surface` owns `GET /.well-known/agent.json`.** Rationale:
   the agent card is the *discovery half of the delegation protocol* — an A2A
   client fetches the card precisely to learn where and how to `POST` a task.
   Card and task endpoint are two halves of one protocol surface; splitting the
   card onto a second surface is what created the shadow. The `standard`-tier
   delegation surface is the protocol-complete one, so it owns both halves.
2. **`a2a_agent_card` stops mounting that route.** It becomes a
   **declaration-only** surface (no `mount()`): it keeps its `metadata`,
   `standard_refs`, and `openapi` fragment so the card capability still appears
   in `/api/surfaces`, llms.txt, and OpenAPI, but it registers no middleware and
   matches no request. Per `domain_model`'s source-of-truth rule, when a
   declaration-only surface and an active surface describe the same artifact, the
   active surface's served representation wins — here, the delegation surface's
   card body. The `GET /.well-known/agent-card.json` alias moves to the
   delegation surface alongside the canonical route, so the alias is not orphaned.
3. **The served card representation is the delegation surface's**, because it is
   the protocol-complete one: it advertises the task endpoint's existence (an A2A
   client needs that), whereas the document-only card describes discovery alone.
   Both build `skills[]` from `collectTools()`, so the tool listing is identical
   either way; the delegation card is the strict superset.

Why this is the right cut and not the reverse (drop the delegation surface's card
and keep the document surface's): a framework-neutral A2A card that omits the
delegation endpoint would force every host that wants delegation to re-mount the
route, recreating the collision per host. Owning both halves on one surface keeps
the protocol coherent and the route single-owned. After this change exactly one
surface registers `/.well-known/agent.json`, so the `surface_activation` stream
attributes every card fetch to `a2a_delegation_surface` with no ambiguity, and
the catalog row for `a2a_agent_card` is honestly marked declaration-only.

This decision lives in Part 1 because both surfaces are framework-shipped card
generators. The catalog *site* (Part 2) consumes the result like any host: it
enables both `pattern_id`s, one active and one declaration-only, and its catalog
table records the same active/declaration distinction (`catalog_schema`).

## telemetry_spec_details

- One event per surface activation, emitted after the handler settles (so
  `status` and `latency_ms` are accurate). Unlike the current
  `createSurfaceActivationMiddleware` (`await next()` then emit, which silently
  drops events on throw), the library emits from a `finally` so errored requests
  still produce an event — see `tracing_mechanism`.
- Latency semantics differ by role and that is fine: a `terminal` surface's
  `latency_ms` is its own handler time; a `passthrough` surface that wraps
  downstream will see `latency_ms` that includes the downstream surface it sits
  in front of. Use `surface_role` + shared `request_id` to disentangle the two
  when querying. If per-surface self-time is ever needed for pass-through
  surfaces, capture it as a separate `self_ms` field rather than redefining
  `latency_ms`.
- `request_id` is assigned once per request and reused; surfaces must not
  regenerate it. **Ownership:** the adapter assigns it (via the exported
  `generateRequestId`) on first touch if the request scope has none, and reuses a
  host-supplied id if one is already set — so the library is self-sufficient
  whether or not the host has its own edge middleware (the reference's
  `src/app.ts` sets `requestId` before surfaces mount; a host without that still
  gets correlation for free).
- Client classification (`bot` / `agent` / `browser` / `unknown`) ships in the
  library with the existing pattern lists; allow the host to extend the lists via
  config.
- `visitor_fingerprint` stays a salt-free SHA256 of `ip|ua` truncated to 12
  chars. Cross-site correlation is handled by `site_id` (below), never by
  changing the fingerprint.
- `site_id?: string` ships **now**, not later — it is one cheap field and adding
  it from day one makes the unified stream queryable per property without a
  schema migration. Populated from `SurfacesConfig.serviceName` (or an explicit
  `siteId` override) by the telemetry layer; surfaces never set it. (This
  resolves the earlier tension between this section and `open_questions` — the
  answer is "add now.")
- Default sink: `JSON.stringify(event)` to stdout (unchanged). Hosts wire Axiom
  via the sink, matching how `axiomLogger` is used in `src/app.ts`.

# Part 2 — Catalog site

## catalog_site

The catalog site is a **normal service that follows the platform paradigm**, and
it is the canonical deployable of `lib/surfaces`
(`https://surfaces.eloquentanalytics.com`). It uses the Part 1 framework exactly
the way every other service
does: it imports the library, registers `builtinSurfaces` plus its own active
surface, supplies a `Backend`, and calls `mountAll`. The difference from the rest
of the repo is *what its tools do*: its tools read and write **the catalog of
registered surfaces across the whole platform**.

This is the self-referential part. Every service self-describes its surfaces;
historically that description was assembled in-process at request time from the
live registry (the `in-process aggregation` the banner names). The target
architecture **persists** those descriptions: each service POSTs its catalog
entries to the catalog site on boot (`boot_registration`), the site stores them
in a `surfaces` Postgres schema (`catalog_schema`), and the site's read tools
serve the union back. The catalog stops being "whatever this one process happens
to have registered" and becomes "what the platform has registered, durably,
queryable by anyone."

The site follows the read/mutate split that governs every service:

- **Read tools observe state.** `list_surfaces(category?)` and
  `get_surface(pattern_id)` are importable and agent-discoverable. A sibling
  service (models, complete/jobs, etc.) that already holds a SELECT-only grant on
  the `surfaces` schema may import these and read the catalog **in-process** —
  the same in-process-read affordance every read tool on the platform offers.
- **Mutate tools effect state.** `register_surface`, `update_surface`, and
  `deprecate_surface` change catalog rows. They are **HTTP-only outside the
  owning container** and **internal-gated** (HMAC), the same convention account's
  write path uses (`spec/auth.md` §6.1;
  `lib/account/src/middleware/internal-gate.ts`). No sibling writes the
  `surfaces` schema directly; Postgres role
  grants make the schema SELECT-only for everyone but the catalog role, so the
  database enforces the boundary the way it does for `account`.

Public reads of the catalog are **anonymous** — surfaces is a public catalog,
consistent with its current public stance. `resolvePrincipal` resolves
`{ kind: "anonymous" }` for the read tools and the web shells; no auth gate, no
session, no key form on `GET /`, `/app`, or the two read-tool endpoints. Auth
applies only to the mutate tools, and only as the internal HMAC gate — not a
user-facing login.

## catalog_schema

`spec-leads`. Surfaces persists its catalog now — it is the **9th** stateful role
+ schema, provisioned in `db/bootstrap.sql` alongside the per-service schemas (the
`surfaces` role owns the schema; every sibling holds SELECT-only via the blanket
read matrix; writes stay own-schema, the same isolation invariant as every other
service). The DDL is `db/surfaces-catalog.sql`.

The catalog is cut along **four axes**, one table each, at a finer grain than the
old flat `surfaces.catalog` sketch. Two of the axes are independent lifecycle
states and must not be conflated (the old `category` + `deprecated_at` pair did):

- **`category` (maturity)** — `standard | emerging | speculative`. How settled the
  underlying standard is. Description only.
- **`exposure` (deployment)** — `reserve | experiment | live | deprecated`. Whether
  and where the entry is served; the gate the catalog-driven page filters on. A
  `speculative` pattern can be `live`; a `standard` one can sit in `reserve`.

### `surface` — the umbrella capability (unit of presentation)

One row per `(service, pattern_id)`; what an agent READS about. Columns: `category`
(maturity), `exposure` (default `reserve`), `metadata jsonb` (the full
`SurfaceMetadata` blob — description, user_story, user_types, when_to_use,
artifacts, detection_rule, standard_refs, the active/declaration-only marker, any
`tools[]`/`openapi`), `registered_at`, `updated_at`, `exposure_since`,
`registered_by`. **PK `(service, pattern_id)`** — the same `pattern_id` exists once
per service (every service ships `robots_txt`, the a2a card…), so identity is the
pair; this is what makes re-registration an upsert (`boot_registration`) and lets
`list_surfaces` return the cross-service union. Deprecation is
`exposure = 'deprecated'` — a state, not a delete; the row stays queryable.

### `access_pattern` — a differentiable request signature (unit of measurement)

Child of `surface`, **PK `(service, pattern_id, access_key)`**, FK → `surface`. The
TRACKED unit, 1:1 with `surface_activation.access_pattern`. Columns:
`detection_rule` (the observable signature — path / method / header / tag), `tag`
(the value stamped into the activation event — the `?via=…` param or
`X-Eloquent-Access-Pattern` header the affordance carries, which is what makes two
affordances that hit the same endpoint separable in telemetry), `exposure` (gated
at this grain too), `experiment_id` (set while in trial), `metadata`. Two
affordances that funnel to the same request and carry no distinguishing `tag` are
ONE access pattern — not two rows; their difference is an experiment variant, not
a catalogued pattern.

### `modifier` — a cross-cutting aspect

**PK `(service, modifier_id)`**. An aspect that rides across many surfaces, stated
ONCE on the page (content negotiation, dry-run, cost headers). Columns:
`description`, `applies_to jsonb` (`"all"` or an array of `pattern_id`s),
`detection_rule`, `exposure`, `metadata`. `markdown_negotiation` is a modifier, not
a peer surface — this is what "the markdown header can come on any surface" means
structurally, and it keeps a markdown fetch of a page attributed to the surface it
hit (with `modifier` recorded) rather than to a phantom "markdown surface".

### `experiment` — a cohort-gated trial

**PK `id`**. The home for distinctions passive tracking cannot separate
(annotated-vs-plain forms, header-vs-footer nav, REST-vs-MCP transport). Columns:
`hypothesis`, `cohort_rule jsonb` (assigns a visitor to a bucket off the
`visitor_fingerprint` telemetry already computes — no account coupling),
`variants jsonb`, `status` (`draft | running | concluded`), `decision`
(`promote | retire`), `started_at`, `concluded_at`. `access_pattern.experiment_id`
soft-references it (no FK, so a concluded experiment can be pruned without
cascading into the live catalog); a concluded experiment's `decision` drives the
exposure change that promotes a reserve pattern to `live` or retires it.

Indexes: btree on `surface.category` and `surface.exposure`, a partial index on
`surface (exposure = 'live')` (the hot "render for a normal visitor" read),
`access_pattern` by surface / exposure / experiment, and `modifier` / `experiment`
by their lifecycle column.

## catalog_tools

`spec-leads` for the mutate tools and for the catalog-backed reads;
behavior-preserving in *shape* for the read tools (`list_surfaces` /
`get_surface` already exist against the in-process registry per `website.md` —
the change is the data source, see `migration`).

### Read tools (observe; importable + agent-discoverable; anonymous)

| Tool | Args | Returns | Notes |
|---|---|---|---|
| `list_surfaces` | `{ category?, exposure?, fingerprint? }` | `Surface[]` (each with its `access_patterns[]` + applicable `modifiers[]`) | SELECT from `surfaces.surface` joined to `access_pattern` / `modifier`. Optional `category` (maturity) filter. **Exposure filter defaults to `live ∪ (experiment patterns whose `cohort_rule` matches `fingerprint`)`** — `reserve` rows never returned without `{ exposure: 'all' }`. This is the query the catalog-driven page renders. Cross-service union. |
| `get_surface` | `{ pattern_id, service? }` | `Surface` with `access_patterns[]` + `exposure` (or array if ambiguous) | Finds by `pattern_id`; when `service` is omitted and the `pattern_id` exists for multiple services, returns all matches. Throws `ValidationError` (400 problem+json) when `pattern_id` is missing or no row matches. |
| `list_modifiers` | `{ exposure? }` | `Modifier[]` | The cross-cutting aspects, stated once on the page. Default `live`. |

Both descriptors carry `readOnlyHint: true`, `openWorldHint: false`, and are the
source of truth for the MCP card's tool listing and the A2A card's skills array
(`website.md`). Because they are read tools, a sibling holding the SELECT grant
may import the handlers and run them in-process against the shared connection
(`catalog_site`).

### Mutate tools (effect state; HTTP-only outside the container; internal-gated)

| Tool | Args | Effect | Idempotency |
|---|---|---|---|
| `register_surface` | `{ service, pattern_id, category, exposure?, metadata, ... }` | **Upsert** one `surface` row keyed by `(service, pattern_id)`. `exposure` defaults to `reserve` on first insert (new capabilities land held back); a re-register preserves the current `exposure` unless one is supplied. | Idempotent: re-registering overwrites `category`/`metadata`/`updated_at`. `registered_at` preserved. |
| `register_access_pattern` | `{ service, pattern_id, access_key, detection_rule, tag?, exposure?, experiment_id?, ... }` | **Upsert** one `access_pattern` row under its surface. | Idempotent on `(service, pattern_id, access_key)`. |
| `register_modifier` | `{ service, modifier_id, description, applies_to, detection_rule, exposure?, ... }` | **Upsert** one `modifier` row. | Idempotent on `(service, modifier_id)`. |
| `set_exposure` | `{ service, pattern_id, access_key?, exposure }` | Move a surface (or one access pattern) along `reserve → experiment → live → deprecated`; stamps `exposure_since`. The promote/retire lever. `deprecate_surface` is sugar for `set_exposure(…, 'deprecated')`. | Idempotent: setting the current exposure is a no-op success; a deprecated row stays queryable. |
| `update_surface` | `{ service, pattern_id, patch }` | Partial update of `metadata`/`category`; 404 if absent. | Idempotent on identical patches. |
| `upsert_experiment` | `{ id, hypothesis, cohort_rule, variants, status?, decision? }` | **Upsert** an `experiment`; concluding one (`status: concluded` + `decision`) is what authorizes the matching `set_exposure` promote/retire. | Idempotent on `id`. |

All three are reachable **only** over HTTP behind the internal HMAC gate
(`X-Account-Internal-Auth: t=…,sig=…`, ±300 s skew, IP allowlist, constant-time
compare — the byte-exact recipe in `spec/auth.md` §6.1 and
`lib/account/src/middleware/internal-gate.ts`). The catalog site reuses that
gate, configured with its own `SURFACES_INTERNAL_SECRET` + IP allowlist; it does
**not** invent a second signing scheme. There is no in-process write affordance:
a sibling cannot import a mutate handler and write the schema, both because the
schema grant is SELECT-only for it and because the handlers are wired only behind
the gate. This is the same write-isolation invariant account enforces.

`register_surface` is `bulk-capable`: a service registering its full fleet on
boot sends one request carrying an array of entries (or repeats the call per
entry — both are idempotent), and the handler upserts each. Bulk and per-entry
registration converge on the same rows, so ordering is irrelevant
(`boot_registration`).

## boot_registration

`spec-leads`. This replaces request-time in-process self-description with
boot-time persistence, **without ever making a service's own boot depend on the
catalog being up.**

### The mechanism

On boot, after a service has built its in-memory registry (the same
`builtinSurfaces` + own surfaces it already assembles), it POSTs its catalog
entries to the catalog site's `register_surface` mutate endpoint, signed with the
internal HMAC gate. The payload is the service's surface metadata: one entry per
registered `pattern_id`, carrying `service`, `category`, `metadata`, and the
active/declaration-only marker.

### Never fail-fast — retry until success

A service **must come up even when surfaces is down.** Boot registration is a
**fire-and-retry background task**, never a boot gate:

- The service finishes its own startup and begins serving regardless of whether
  registration has succeeded. Registration runs off the critical path.
- On failure (surfaces unreachable, 5xx, gate misconfig at the far end), the
  service retries with backoff **until success**, indefinitely. It does not crash,
  does not block readiness, does not degrade its own request handling.
- When surfaces returns, the queued entries sync. Because `register_surface` is
  an idempotent upsert keyed by `(service, pattern_id)`, replaying the whole fleet
  is safe — a retry after a partial success simply re-upserts identical rows.

This is the same posture the platform takes elsewhere for cross-service writes
(fire-and-forget + retry, never a hard dependency): a transient catalog outage
degrades *discovery freshness*, never *service availability*.

### Idempotency and ordering independence

- **Re-registration upserts.** A redeploy of `complete` re-sends its fleet;
  every entry overwrites its existing `(service, pattern_id)` row
  (`category`/`metadata`/`updated_at` refreshed, `registered_at` preserved,
  `deprecated_at` cleared). No duplicate rows, no churn beyond `updated_at`.
- **Ordering is irrelevant.** Services register in whatever order they happen to
  boot; entries within a fleet upsert in any order; a retried fleet re-upserts in
  any order. The final catalog state is a pure function of the latest entry each
  service sent, independent of arrival order. Two services registering the same
  `pattern_id` (e.g. both ship `robots_txt`) produce two distinct rows keyed by
  `service`, never a conflict.
- **Removal is explicit.** A service that stops shipping a surface does not have
  its row auto-pruned (the catalog can't distinguish "removed" from "this boot's
  registration hasn't arrived yet"). Removal is a deliberate `deprecate_surface`
  call, not an absence. This keeps the catalog stable across rolling deploys
  where old and new instances overlap.

### What the catalog serves before a service has registered

A service that has never registered (fresh schema, or the service has never
booted against this catalog) simply **has no rows**, so `list_surfaces` /
`get_surface` return nothing for it — an empty catalog is a valid, queryable
state, not an error. The catalog is honest about absence: it serves what has been
registered, and a not-yet-registered service is indistinguishable from a
nonexistent one until its first successful registration lands. During the
migration window the site falls back to the in-process registry so the catalog is
never empty while services are still being cut over (`migration`); once every
service registers, the persisted catalog is the sole source and the fallback is
removed.

## web_shells

`spec-leads` for the catalog-backed data source; the shell structure is already
specced. The catalog site serves two audiences from one origin, absorbing the
backlog item *"surfaces: add agent + human web shells to `site/`."*

- **Agent console** (`GET /`) — the catalog browser, optimized for coding-agent
  comprehension. It calls the catalog read tools (`list_surfaces`,
  `get_surface`) and renders the registry. Full page spec in `spec/web-agent.md`.
- **Human view** (`GET /app`, `/app/*`) — a visually richer exploration of the
  same catalog data. Full page spec in `spec/web-human.md`.

Both are anonymous (`catalog_site`). The agent console carries the standard
typography block (monospace stack, `0.875rem` minimum, `#222` / `#444` contrast,
dark-mode overrides) per `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`; that block is
specified inline in `web-agent.md`.

## deployable_contract

When deployed as a service in this monorepo, the catalog site ships through
the standard `ServiceModule` contract in `src/service.ts`:

```ts
export interface ServiceModule {
  name: "surfaces";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}
```

`createApp(env)` parses env via `src/config.ts`, loads the prebuilt agent and
human distributions from `src/web/{agent,human}/`, and delegates to
`createSurfacesApp(deps)` in `src/app.ts`. The deployable concrete shape — the
three-face routing (`GET /` agent, `GET /api/*` JSON, `GET /app/*` human), the
catalog backend's read tools (`list_surfaces`, `get_surface`) and mutate tools
(`register_surface`, `update_surface`, `deprecate_surface`), the static asset
mounting, the `surfaces` schema connection, the internal-gate wiring for the
mutate endpoints, and the `siteToolInvocationSurface` registration — lives in
`spec/website.md`. The page-level specs for the two web shells live in
`spec/web-agent.md` and `spec/web-human.md`.

The catalog site is the canonical deployable. It is a real service that uses the
library protocol (Part 1) to expose its tools — an illustration of how any host
wires a `Backend`, not a library-shipped reference implementation. The library
defines the framework; the catalog site is a concrete example of a host that uses
it. There is no separate library-shipped `src/reference/` entry point or
`eloquentsurfaces/reference` public export.

## open_questions

1. Tool schema *authoring* (location is resolved). **Resolved:** the descriptor
   lives on `Backend.descriptors`, co-located with the handler, as the single
   source of truth (see `backend`); surfaces reference tools by name. **Still
   open:** should `ToolDescriptor.inputSchema` be authored by hand, or derived
   from a validation schema (zod/valibot) so OpenAPI + MCP + runtime validation
   all come from one definition? Recommend zod with a JSON-Schema emitter. Note
   the real work this implies: the reference already
   carries the duplication this would fix, in three incompatible shapes —
   `src/routes/mcp.ts` authors zod *raw shapes* (not JSON Schema),
   `src/routes/openapi.ts` hand-writes JSON Schema, and each surface's `artifacts`
   is free text. `collectTools()` unifying these is genuine new design, not a
   merge of existing JSON Schema.
2. How opinionated should the library-provided discovery surfaces be? Proposal: ship them
   but make every served field overridable via a `SurfacesConfig` object; a site
   provides name, base URL, contact, auth server, and the library fills the rest.
3. Remote backend auth. `httpProxyHandler` needs a credential model for talking
   to "some backend server." Bearer token from env is enough for v1; design the
   `AuthConfig` so mTLS / signed-request can be added.
4. Naming: `tool` vs `operation`. MCP terminology says "tool call," so use
   `tool` consistently, even for non-MCP surfaces, to avoid a second vocabulary.

Resolved during this revision (moved out of open questions): per-site identity
(`site_id` ships now — see `telemetry_spec_details`); `RequestContext` shape
(thin interface, not Hono `Context` — see `framework_adapter`); the
`ToolCall` -> backend control flow (see `dispatch`); error-path telemetry
(`try/finally` emit *with in-wrapper error mapping* — see `tracing_mechanism`);
config plumbing (`mountAll` takes `config`; surface selection via
`builtinSurfaces` + `enable` allowlist); presentation ownership (request-side
`presenters`/surface, never `Backend` — the `Backend.present` HTTP coupling was
removed); the error taxonomy (`ValidationError`/`UnauthorizedError`/
`ToolNotFoundError`/`BackendError` with the `rejected`=4xx / `error`=5xx split);
pass-through emission (auto-detected by response diffing, `markActivated()`
override — no per-surface boilerplate); tool schema source of truth (lives on
`Backend.descriptors`); principal resolution (`resolvePrincipal` hook,
`ctx.principal`); `client_ip`/`request_id` sourcing (adapter-populated); and
`route()` being dropped from `SurfaceRouter` for v1.

# Migration

## migration

How the framework / catalog split lands incrementally. The split has two halves
with very different risk profiles, and they are sequenced so the import surface
never breaks and the catalog is never empty during cutover.

### Half 1 — Framework extraction is re-export-shaped (Class A, behavior-preserving)

The framework already exists in `src/` and is already imported by every sibling
via the five stable subpaths (`.`, `/auth`, `/hono`, `/static`, `/logger`).
Carving out Part 1 as "the framework" is a **labeling and boundary** change, not
a code move: the modules stay where they are, the exports keep their names, and
the behavior is identical. This is Class-A (re-export-shaped) work — no
consumer's import statement changes.

**Stable exports that must not break** (imported by name across the monorepo —
see the import census: `eloquentsurfaces` ~91 sites, `/auth` ~67, `/hono` ~15,
`/static` ~9, `/logger` ~9):

- the root export (`.`) — registry, error classes, types, `TelemetrySink`,
  `createLogger`,
- `eloquentsurfaces/auth` — the platform auth module (`spec/auth.md`),
- `eloquentsurfaces/hono` — `honoAdapter`,
- `eloquentsurfaces/static` — distribution loading + mounting,
- `eloquentsurfaces/logger` — the shared pino logger.

These five are a frozen interface for the duration of the split. Any internal
reorganization that supports the catalog site must preserve them verbatim;
breaking one would touch ~190 call sites across `lib/*` and is out of bounds for
this work. (`/read-tools` and `/service` exist today too and likewise stay
stable.)

The only framework behavior change in this revision is the a2a route-ownership
fix (`a2a_card_ownership`): `a2a_agent_card` becomes declaration-only and
`a2a_delegation_surface` owns `/.well-known/agent.json`. That is a contained
surface-registration change, not an export change — no consumer import breaks.

### Half 2 — Catalog site is new-build (schema + boot registration + shells)

The catalog *site* is greenfield against today's running behavior:

1. **Schema.** Add `surfaces` as the 9th role + schema in `db/bootstrap.sql`
   (own-schema write, SELECT on all others) — **done** — and create the four
   catalog tables (`surface`, `access_pattern`, `modifier`, `experiment`) via
   `db/surfaces-catalog.sql` (`catalog_schema`). Surfaces is no longer stateless.
2. **Mutate tools + gate.** Build `register_surface` / `register_access_pattern` /
   `register_modifier` / `set_exposure` / `update_surface` / `upsert_experiment`
   behind the internal HMAC gate reused from the auth module (`catalog_tools`).
3. **Catalog-backed read tools.** Re-point `list_surfaces` / `get_surface` (and add
   `list_modifiers`) at the catalog tables (they exist today against the in-process
   registry; the data source moves and the shape gains nested `access_patterns[]` +
   the exposure/cohort filter).
4. **Boot registration.** Add the fire-and-retry boot POST to each service
   (`boot_registration`). This is per-service work, rolled out incrementally;
   because registration is non-blocking and idempotent, services can adopt it one
   at a time with no coordination.
5. **Web shells.** The agent console + human view against the catalog read tools
   (`web_shells`, `web-agent.md`, `web-human.md`).

### Cutover — in-process aggregation stays as the fallback until everyone registers

The dangerous step is switching the catalog's *served* answer from "this
process's live registry" to "the persisted `surfaces.catalog` table." It happens
**last**, and the in-process path remains the fallback until every service has
registered at least once:

- While any service has not yet registered, the catalog site serves the **union**
  of the persisted table and its own in-process registry, so the catalog is never
  emptier than today's in-process behavior. A `pattern_id` present in both prefers
  the persisted row (it carries the registering service's identity and timestamps).
- As each service's boot registration lands, its rows appear in the table; the
  in-process fallback for that service becomes redundant.
- Once **every** service registers, the persisted catalog is the sole source and
  the in-process aggregation fallback is removed. Only at that point does
  `in-process aggregation` (the behavior the banner names as today's authority)
  stop being load-bearing.

This ordering means each step is independently shippable and reversible: the
framework relabel breaks nothing; the schema and mutate tools are additive; boot
registration is non-blocking per service; and the read-path cutover is gated on
the union fallback so a missed registration degrades freshness, never
availability. The frozen triple at current `main` governs running behavior until
the final cutover removes the fallback.
