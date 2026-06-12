# Eloquent Surfaces — Module Specification

Status: draft / design
Audience: whoever implements the `eloquentsurfaces` extraction
Reference codebase: `/Users/philipodonnell/Projects/eloquentpoll` (this repo)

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

For a backend that needs zero business logic, the library ships the `llm` and
`mirror` reference handlers (see `reference_app`): `llm` answers any tool call by
hallucinating a response, `mirror` echoes the call back. They make a deployment
live before any real tool exists.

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

// Reference backend tools (see reference_app). NOTE: llmHandler/mirrorHandler are
// new code with no equivalent in the reference repo; "echo" = mirror,
// "complete" = llm. commonErrorHandler is also new shared code.
export function llmHandler(opts: { model: string; apiKey?: string }): ToolHandler; // "complete": hallucinate a response
export const mirrorHandler: ToolHandler;                                           // "echo": return the request + tool_call
export function commonErrorHandler(err: unknown, ctx: RequestContext): Response;   // maps the error taxonomy -> RFC 9457 problem+json + outcome

// Framework adapters and the reference app live in SEPARATE entry points so the
// core (everything above) imports no framework and stays dep-free. createReferenceApp
// is NOT exported from the core index — importing it pulls Hono, which is why it
// lives under its own entry. Its return type is the host framework's app type.

// eloquentsurfaces/hono
export function honoAdapter(app: Hono): SurfaceRouter;

// eloquentsurfaces/reference
export function createReferenceApp(config: SurfacesConfig): Hono; // fully deployable demo wired to { mirror, llm } + commonErrorHandler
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
      robots_txt.ts
      sitemap_xml.ts
      oauth_discovery.ts
      api_catalog.ts          # RFC 9727
      mcp_server_card.ts
      a2a_agent_card.ts
      llms_txt.ts             # body generated from registry + config
      link_headers.ts
      ...
    reference/
      # tools live on the BACKEND side of tool_call — they are handlers, not
      # surfaces (see two_layers_paradigm). The surface fleet above routes to them.
      backend.ts            # reference Backend: { mirror, llm } handler map
      mirror_handler.ts     # mirrorHandler: ToolHandler — echo the tool_call
      llm_handler.ts        # llmHandler(): ToolHandler — hallucinate via LLM
      errors.ts             # commonErrorHandler (RFC 9457) + optional error middleware
      app.ts                # createReferenceApp(config) — wires surfaces + backend; imports Hono
  examples/
    reference/              # runnable entrypoint: `node examples/reference`
  test/
```

The `exports` map exposes three entry points: the core (`.`, framework-free),
`./hono` (the adapter), and `./reference` (the deployable demo). Hono is a
dependency only of the latter two.

The split that matters: **core (`src/index.ts` + registry + telemetry +
tool-call + types) has zero framework dependencies.** Hono appears only under
`adapters/` and `reference/`. The shipped surfaces in `src/surfaces/` are part of
the core and therefore use the framework-neutral `RequestContext`, not Hono's
`Context` (see `framework_adapter` for why that decision is load-bearing). This
keeps the door open for an Express/Fetch/Node-http adapter later without touching
the core or the surfaces.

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

## reference_app

Because the abstraction is abstract, the library ships a small, **fully
deployable** reference app (`examples/reference`, also exported as
`createReferenceApp(config)`). Its only job is to make the spine concrete: spin
it up, point any agent at it, hit any registered surface, and watch the
activation telemetry. It is the skeleton a real host clones and then swaps the
backend on.

The whole point is that the reference app proves you can stand up the entire
surface fleet — every discovery document, MCP card, OpenAPI, llms.txt, the API
endpoints — with a backend that has essentially no business logic. It makes the
two-layer split (see `two_layers_paradigm`) concrete: the surfaces are unchanged
middleware; the backend carries the tools.

### reference_tools

The reference `Backend` is complete with exactly two tools, `mirror` and `llm`.
They are `ToolHandler`s in the `Backend.handlers` map — backend code, not
surfaces — grouped here by access pattern:

#### Read tools

Read tools observe and have no side effects; a host (or sibling service)
may import and invoke them in-process. (When a read tool touches the
shared Postgres, cross-schema grants are SELECT-only, so the database
enforces read-only access.)

- **`mirror`** — echoes back exactly what the caller sent (method, path,
  headers, parsed body, and the `tool_call` it received). No business logic at
  all. It lets you see precisely how a surface normalized an inbound request into
  a `tool_call` with nothing in the way — a deployable request inspector.

#### Mutate tools

Mutate tools effect state (or spend, in the case of an upstream LLM
call) and are only legitimately reachable through the hosting service's
HTTP boundary (auth, audit); callers outside the container must use
HTTP, never an import.

- **`llm`** — takes the normalized `tool_call` arguments and sends them to an
  LLM, returning whatever the model hallucinates. This shows a route does not
  need a hand-written implementation to be live — its tool can bottom out in a
  single LLM call that fabricates a plausible answer.

The surfaces in the reference app (the standard discovery + API + MCP fleet) are
unchanged middleware; in the reference deployment their `tool_call`s simply route
to `mirror` or `llm`. Selecting which tool a surface targets is config
(per-surface or per-request), so the same deployment runs in "echo" or
"hallucinate" mode. A real host registers its own tools in `Backend.handlers`
and points surfaces at them — the surface layer never changes.

**The "free tier" posture is generic, not poll-specific.** The reference repo's
`free_unauthenticated_quick_poll` looks domain-specific because of its name, but
strip the poll details and what remains applies to *any* surface routed to the
`llm` ("complete") tool: an unauthenticated, anonymous-principal request whose
backend uses rate-limited free models and therefore has an **unpredictable
completion date** (it may be queued, throttled, or slow). That is a posture a
surface adopts — anonymous principal + route to a free/rate-limited tool — not
business logic. The library expresses it as configuration: a surface can resolve
an anonymous `Principal` and target the free tier of whatever tool it points at,
and the `llm` handler (or a host's own handler) is free to back that tier with
cheap, rate-limited models and make no latency guarantee. So "free,
unauthenticated, eventually-completes" is a reusable mode of the surface->tool
routing, available to every surface, not a one-off poll feature.

### error_handling

Error handling spans both layers via shared library code — it is the one thing
both surfaces and tools lean on:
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

With those two tools and the shared error code, the reference app is a
self-contained, deployable demonstration of the entire architecture — assembled
out of the same middleware-plus-shared-code pieces a host uses, with nothing
special reserved for the library.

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
surface — see the "free tier" note in `reference_tools`. It is the clearest
reference example of routing to a free, rate-limited backend tool, so the library
generalizes that posture rather than discarding it as poll logic.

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

## deployable_contract

When deployed as a service in this monorepo, `eloquentsurfaces` ships through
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
catalog backend's two tools (`list_surfaces`, `get_surface`), the static asset
mounting, and the `siteToolInvocationSurface` registration — lives in
`spec/website.md`. The page-level specs for the two web shells live in
`spec/web-agent.md` and `spec/web-human.md`.

The earlier `mirror` + `llm` reference-tool sketch described in `reference_app`
above documents the *library protocol*. The canonical deployable is the
catalog service described in `website.md`. There is no longer a separate
`src/reference/` entry point or `eloquentsurfaces/reference` public export.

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
