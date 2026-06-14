# Website Spec

The surfaces service ships as one deployable that exposes its own catalog. The
service registers every builtin surface, adds two backend tools for querying
the catalog, and serves a homepage that renders the registry. The result is
self-referential -- agents discover the service through standard discovery
endpoints, then query what surfaces exist through traced tool invocations.

## How it works

The service lives entirely inside `src/`. Internal modules use relative imports
(`./adapters/hono.js`, `./registry.js`, etc.); there is no inner workspace and
no `eloquentsurfaces` package import from within `lib/surfaces/` itself.
External consumers still import the published package via the entry points
declared in `package.json`:

- `eloquentsurfaces` -- registry, error classes, types, telemetry sink
- `eloquentsurfaces/hono` -- the `honoAdapter` that bridges Hono's routing to
  the library's neutral `SurfaceRouter`
- `eloquentsurfaces/logger` -- shared pino logger
- `eloquentsurfaces/static` -- prebuilt distribution loading and mounting
- `eloquentsurfaces/service` -- ServiceModule entrypoint for monorepo services
- `eloquentsurfaces/auth` -- authentication & session management
- `eloquentsurfaces/read-tools` -- catalog query tools

The deployable is wired through `src/service.ts` (the `ServiceModule` contract
shared with every other service in this monorepo). It is built with `tsc`; the
service runs the compiled `dist/`.

## File structure

```
src/
  main.ts                             Node entrypoint; starts Hono listener
  service.ts                          ServiceModule { name, createApp(env) }
  app.ts                              createSurfacesApp(config, opts): Hono + mountAll
  backend.ts                          createSurfacesBackend(): { list_surfaces, get_surface }
  config.ts                           env parsing (PORT, BASE_URL, SERVICE_NAME, CONTACT)
  index.ts                            Public API exports (types, registry, telemetry, etc.)
  homepage.ts                         renderAgentHomepage / renderHumanHomepage overrides
  registry.ts                         registerSurface, resetSurfaces, mountAll, etc.
  tracer.ts                           RequestContext + dispatch tracing
  telemetry.ts                        SurfaceActivationEvent + telemetry sink
  logger.ts                           Pino logger factory
  types.ts                            SurfaceRegistration, Backend, etc.
  errors.ts                           ValidationError, BackendError taxonomy
  handlers/
    list_surfaces.ts                  ToolHandler for list_surfaces
    get_surface.ts                    ToolHandler for get_surface
  adapters/
    hono.ts                           honoAdapter(app): ConfigurableRouter
    hono-logger.ts                    Hono middleware for telemetry
    static.ts                         loadDistributions, DistributionDirs
  catalog/
    boot.ts                           registerSelfCatalog (persisted catalog self-registration)
    data.ts                           CatalogStore (persisted catalog backend)
    tools.ts                          createCatalogBackend + catalog read/mutate tools
    homepage.ts                       renderCatalogAgentHomepage
    types.ts                          CatalogSurface, Experiment, etc.
  web/
    mount.ts                          registerSurfacesWebSurfaces + static asset serving
    agent/                            agent console distribution (index.html + app.js)
    human/                            human landing page distribution (index.html, app.js)
  surfaces/
    index.ts                          builtinSurfaces[] array (explicit, not auto-imported)
    site_tool_invocation.ts           SurfaceRegistration with mount() + openapi
    a2a_agent_card.ts                 A2A discovery card at /.well-known/agent.json
    [26 more builtin surfaces]
  auth/
    index.ts                          Authentication entrypoint
    middleware.ts                     Auth gating middleware
    principal.ts                      Principal type
    [key derivation, session, OIDC support]
```

## Wiring sequence (app.ts)

`createSurfacesApp(config, opts)` runs the following sequence:

1. `resetSurfaces()` -- clear the global registry (safe for repeated calls in tests)
2. Register all `builtinSurfaces` (33 surfaces total, including Phase 1 builtins + 6 document surfaces + 6 interactive surfaces + 4 browser/middleware surfaces + 7 heavy surfaces + 4 payment surfaces)
3. Register `siteToolInvocationSurface` (tool dispatch surface)
4. Optionally register `siteCatalogModifiersSurface` (catalog write tools, only when a persisted store is wired)
5. Load prebuilt distributions if `opts.distributionDirs` is supplied
6. Build a `configWithContent` that merges homepage overrides + optional catalog homepage renderer
7. Create a Hono app
8. Create the backend: either `createCatalogBackend(store)` (when persisted store is wired) or `createSurfacesBackend()` (registry fallback)
9. Call `mountAll(honoAdapter(app), { backend, config: configWithContent, telemetry, resolvePrincipal })` -- validates tool references, wires dispatch/fail/principal, mounts every enabled surface with tracing
10. Call `registerSurfacesWebSurfaces(app, opts)` to wire static-asset serving for prebuilt distributions and the `/app/*` SPA shell
11. Optionally fire off async `registerSelfCatalog()` to upsert the site's own fleet into the persisted catalog (non-blocking, fire-and-retry)

The homepage is a builtin surface (`agent_homepage`) with full tracing and catalog presence. The service uses override renderers from `config.overrides` and optionally the persisted catalog projection.

## ServiceModule contract (service.ts)

`src/service.ts` exports the standard `ServiceModule` shape every service in
the monorepo implements:

```ts
export interface ServiceModule {
  name: "surfaces";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}
```

`createApp(env)` parses environment variables through `src/config.ts`, resolves
the prebuilt distribution directories, and delegates to `createSurfacesApp`.
The root composition root (`src/main.ts` at repo level) lazy-loads this module
the same way it loads `lib/account/src/service.ts` and `lib/models/src/service.ts`.

The env vars parsed by `src/config.ts`:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Host port (used by the composition root, not by the Hono app) |
| `BASE_URL` | `http://localhost:${PORT}` | Public URL written into discovery cards, llms.txt, OpenAPI |
| `SERVICE_NAME` | `Eloquent Surfaces` | Service name shown on every homepage and stamped into telemetry `site_id` |
| `CONTACT` | `ops@eloquentanalytics.com` | Contact carried in agent/MCP/A2A cards |

Distribution directories are resolved at runtime relative to the compiled
module via `src/web/mount.ts:resolveSurfacesDistributionDirs()`, not from env.

## Backend (backend.ts)

`createSurfacesBackend()` returns a `Backend` with:

| Tool | Handler | Description |
|---|---|---|
| `list_surfaces` | `listSurfacesHandler` | Calls `listSurfaces()` from the registry. Accepts optional `{ category }` to filter by `standard`, `emerging`, or `speculative`. Returns `SurfaceMetadata[]`. |
| `get_surface` | `getSurfaceHandler` | Calls `listSurfaces()` and finds by `pattern_id`. Throws `ValidationError` if `pattern_id` is missing or not found (maps to 400 problem+json via the library's error taxonomy). Returns a single `SurfaceMetadata`. |

Both descriptors carry `readOnlyHint: true` and `openWorldHint: false` annotations. The descriptors are the source of truth for the MCP server card's tool listing and the A2A agent card's skills array.

## Handlers (handlers/*.ts)

Each handler is a plain `ToolHandler` function (the unparameterized form, with `call.args` cast at runtime). This avoids a contravariance issue: `ToolHandler<{ category?: string }>` is not assignable to `Record<string, ToolHandler>` because `ToolHandler` is contravariant on `TArgs`. Casting `call.args` inside the handler body is the pragmatic fix.

Handlers return plain data, never a `Response`. The dispatch pipeline serializes the return value to JSON and wraps it in a `DispatchResult` with a pre-built `Response`.

## Active surface (surfaces/site_tool_invocation.ts)

`siteToolInvocationSurface` is a `SurfaceRegistration` with:

- **metadata** -- `pattern_id: "site_tool_invocation"`, category `standard`, user_types `["coding_agent"]`
- **tools** -- `["list_surfaces", "get_surface"]` (validated against `backend.handlers` by `mountAll`)
- **openapi** -- path fragments for both endpoints, merged into `/api/openapi` by `collectOpenApiPaths()`
- **mount(router)** -- registers `POST /api/tools/list_surfaces` and `POST /api/tools/get_surface`

Each route handler:
1. Parses the JSON body (falls back to `{}` on parse failure)
2. Builds a `ToolCall` with the tool name, parsed args, surface_id, principal, and request_id
3. Calls `ctx.dispatch(call)` which runs the handler through the backend, wraps the result, and returns a `DispatchResult`
4. Returns `response` from the dispatch result

Errors thrown by handlers (e.g. `ValidationError`) propagate through the tracer's catch path, which calls `commonErrorHandler` to produce an RFC 9457 `application/problem+json` response and sets `outcome: "rejected"` on the request context.

## Homepage and human shell

The surfaces service serves two audiences from one process on one origin:

- **`GET /`** -- agent console. A tight, semantic, screenshot- and DOM-legible page listing the catalog's tools and the ServiceProfile decision object. Optimized for coding-agent comprehension. Served by the `agent_homepage` builtin surface. Page spec: `spec/web-agent.md`.
- **`GET /app` and `/app/*`** -- human shell. A visually rich, narrative-driven, accessible exploration page with the same catalog data rendered as exploration UX. Steers automation traffic to `/`. Served as a prebuilt distribution or via `config.overrides.human_homepage`. Page spec: `spec/web-human.md`.

The agent console links to the human shell via `config.humanAppPath` (default `/app`). The legacy `?view=human` query parameter is still honored as a fallback rendered inline by `agent_homepage`, but the primary human experience lives at `/app`.

### Three-tier homepage resolution

Both `agent_homepage` and `human_homepage` resolve their HTML through a three-tier chain:

1. **Distribution** -- if `config.distributions.agent` (or `.human`) contains a prebuilt `index.html`, serve it. This is the production path for hosts that build their front-end as a static SPA.
2. **Override renderer** -- if `config.overrides.agent_homepage` (or `.human_homepage`) provides a `(config: SurfacesConfig) => string` function, call it.
3. **Stock renderer** -- the builtin surfaces fall back to generic renderers that describe the service using the `ServiceProfile` decision object.

The site uses tier 2 (override renderers) for both homepages. Hosts like complete use tier 1 (prebuilt distributions from `web/dist`).

### ServiceProfile

The `ServiceProfile` is a structured decision object that helps agents decide whether this service fits their task. It provides:

- `coreClaim` -- one-sentence summary
- `tagline` -- short marketing phrase
- `summary` -- paragraph description
- `useWhen` / `doNotUseWhen` -- explicit fit criteria
- `inputs` / `outputs` -- what the service accepts/produces
- `decisionRule` -- when to prefer this service
- `whyItWorks` -- how it delivers
- `endpoint` -- primary API endpoint
- `examples` -- concrete usage examples with input/output
- `evidence` -- factual claims about reliability/performance

The library renders the ServiceProfile three ways from one source:
- **HTML sections** via `renderServiceProfileSections()` -- semantic `h2` blocks for agent parsing
- **JSON-LD** via `renderServiceProfileJsonLd()` -- schema.org WebAPI structured data
- **Markdown** via `renderServiceProfileMarkdown()` -- for llms.txt

### Agent homepage override

`renderAgentHomepage(config)` -- agent-focused page explaining "this is the eloquent surfaces catalog" with tool invocation examples, discovery endpoint listing, and the full surface registry in a structured format. Used as the fallback when no agent distribution is loaded; the prebuilt `src/web/agent/index.html` takes precedence when present.

### Human homepage override

`renderHumanHomepage(config)` -- styled HTML page with discovery links bar, surface catalog table, and curl examples for both tool endpoints. Used as the fallback when no human distribution is loaded; the prebuilt `src/web/human/index.html` takes precedence when present.

Both override renderers use minimal inline CSS, no external dependencies, no client-side JavaScript.

## Running

### Local dev

Build the library and start the server with Node:

```sh
npm run build --workspace=lib/surfaces
PORT=3000 BASE_URL=http://localhost:3000 node lib/surfaces/dist/main.js
```

The compiled `dist/main.js` imports the `ServiceModule` from `dist/service.js`, calls `createApp(process.env)`, and starts the Hono listener. Environment:

- `PORT` (default 3000)
- `BASE_URL` (default `http://localhost:${PORT}`)
- `SERVICE_NAME` (default "Eloquent Surfaces")
- `CONTACT` (default "ops@eloquentanalytics.com")
- `SURFACES_DATABASE_URL` (optional; enables persisted catalog backend)

### Production

In production the monorepo's main process lazy-loads the `ServiceModule` from `lib/surfaces/src/service.ts` and invokes `service.createApp(env)` with production environment variables. The deployable URL is `https://surfaces.eloquentanalytics.com`.

## Endpoints

### Builtin discovery surfaces (from the library)

| Endpoint | Surface | Notes |
|---|---|---|
| `GET /robots.txt` | robots_txt | Search engine directives |
| `GET /sitemap.xml` | sitemap_xml | Sitemap for crawlers |
| `GET /.well-known/agent.json` | a2a_agent_card | A2A protocol discovery (agent card ownership) |
| `GET /.well-known/agent-card.json` | a2a_agent_card | A2A protocol discovery (alias) |
| `GET /.well-known/mcp.json` | mcp_server_card | MCP server card |
| `GET /.well-known/mcp/server-card.json` | mcp_server_card | MCP server card (alternate path) |
| `GET /.well-known/oauth-protected-resource` | oauth_discovery | RFC 9728 OAuth discovery |
| `GET /.well-known/openid-configuration` | oauth_discovery | OpenID configuration |
| `GET /api/surfaces` | Built-in intrinsic endpoint | Surface catalog listing |
| `GET /api/openapi` | api_catalog | OpenAPI document (merged from all surfaces) |
| `GET /llms.txt` | llms_txt | LLM model discovery |
| `GET /` | agent_homepage | Agent console (semantic, screenshot-legible) |
| `GET /app` or `GET /app/*` | human_homepage or distribution | Human shell (SPA or static distribution) |
| `GET /?view=human` | agent_homepage | Legacy fallback (inline view toggle) |
| `Link: <...>` | link_headers | Pass-through middleware (all requests) |

### Site-specific endpoints

| Endpoint | Purpose | Handler |
|---|---|---|
| `POST /api/tools/list_surfaces` | Tool: list available surfaces | listSurfacesHandler |
| `POST /api/tools/get_surface` | Tool: get one surface by pattern_id | getSurfaceHandler |
| `POST /api/tools/list_modifiers` | Tool: list catalog modifiers (persisted catalog only) | catalogBackend |

## Telemetry

Every request emits a `surface_activation` event to stdout as JSON. The default sink (`defaultSink`) is `console.log(JSON.stringify(event))`. Each event includes `surface_id`, `method`, `path`, `status`, `latency_ms`, `client_type`, `tool` (for tool-routing surfaces), `outcome` (`ok`/`rejected`/`error`), and `site_id`.

Tool invocations produce events with `tool: "list_surfaces"` or `tool: "get_surface"`. The `link_headers` pass-through produces its own event on every request where it acts (adds `Link` headers). Homepage requests (both `GET /` and `GET /?view=human`) produce events with `surface_id: "agent_homepage"` -- the query param toggle is a view concern within one route, not a separate telemetry identity.

## Error handling

- `ValidationError` thrown by handlers maps to HTTP 400 with `application/problem+json` body and `outcome: "rejected"` in telemetry
- Unknown throws caught by the tracer produce 500 with `outcome: "error"`
- The `edgeErrorHandler` on the Hono app catches anything that escapes the surface layer entirely (last resort)

## Design choices to remember

**Why no inner workspace?** Earlier drafts kept the deployable in a sibling `site/` directory with its own `package.json` depending on the library via `file:..`. That created two competing "reference" entry points and blocked the `ServiceModule` activation contract that every other service in the monorepo follows. Collapsing everything into `src/` means one build, one tsconfig, one set of imports, and one `service.ts` entry that the root composition root can boot.

**Why unparameterized `ToolHandler` with runtime casts?** The `Backend.handlers` record is typed `Record<string, ToolHandler>` where `ToolHandler` defaults to `ToolHandler<unknown>`. Because `ToolHandler` is contravariant on `TArgs`, a `ToolHandler<{ category?: string }>` is not assignable to `ToolHandler<unknown>`. Casting `call.args` inside the handler body is the pragmatic fix -- it avoids leaking generics into the Backend type.

**Why are there two homepage surfaces?** `agent_homepage` is an active surface that owns `GET /` and serves the agent console. `human_homepage` is declaration-only (no `mount()`) so it appears in the surface catalog -- agents discovering the service learn that a human view exists at `/app`. The human shell is served separately (as a prebuilt distribution wired by `web/mount.ts`), not by the `agent_homepage` surface. The legacy `?view=human` query param is still honored inline as a fallback. Telemetry traces as `agent_homepage` for all homepage requests regardless of view param.

**How do homepage overrides and distributions work?** The `resolveHomepageHtml` function checks three tiers: (1) a prebuilt `Distribution` in `config.distributions`, (2) a renderer in `config.overrides`, (3) the stock renderer. This lets hosts serve a fully built SPA, a server-rendered page, or accept the generic default. See "Three-tier homepage resolution" in the Homepage section.

**What is `humanAppPath`?** `SurfacesConfig.humanAppPath` (default `/app`) tells the agent console where to link for "switch to human view," and the `link_headers` surface appends `Link: <base+humanAppPath>; rel="alternate"` to every `GET /` HTML response so a human who lands on the agent page can reach the human-facing app. Hosts that serve their human SPA at a different path can override it. The stock renderers and the service both respect this field. `llms.txt` is agents-only and does NOT reference `humanAppPath`.

**Why `resetSurfaces()` at the top of `createSurfacesApp`?** The library's registry is a global singleton. Without the reset, calling `createSurfacesApp` twice (in tests, or if the module is re-imported) would throw "Surface already registered" errors.
