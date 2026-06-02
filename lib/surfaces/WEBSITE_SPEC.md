# Website Spec

The `site/` directory contains a standalone Node.js application that dogfoods the `eloquentsurfaces` library. Its content is the surface catalog itself: the site registers every builtin surface, adds two backend tools for querying the catalog, and serves a homepage that renders the registry into an HTML table. The result is self-referential -- agents discover the site through standard discovery endpoints, then query what surfaces exist through traced tool invocations.

## How it works

The site depends on the library via `"eloquentsurfaces": "file:.."`. It imports from three entry points:

- `eloquentsurfaces` -- registry functions (`resetSurfaces`, `registerSurface`, `mountAll`, `listSurfaces`, `builtinSurfaces`), error classes (`ValidationError`), types, and `defaultSink`
- `eloquentsurfaces/hono` -- the `honoAdapter` that bridges Hono's routing to the library's neutral `SurfaceRouter`
- `hono` / `@hono/node-server` -- HTTP framework and Node.js server

No build step. tsx runs TypeScript directly; `tsc --noEmit` is used only for type checking.

## File structure

```
site/
  package.json                        private, type:module, file:.. dep
  tsconfig.json                       ES2022 / NodeNext, noEmit
  index.ts                            entry point: PORT/BASE_URL from env, serve()
  app.ts                              createSiteApp(): registry wiring + mountAll
  backend.ts                          createSiteBackend(): Backend with two tools
  homepage.ts                         renderAgentHomepage() + renderHumanHomepage(): override renderers
  handlers/
    list_surfaces.ts                  ToolHandler for list_surfaces
    get_surface.ts                    ToolHandler for get_surface
  surfaces/
    site_tool_invocation.ts           SurfaceRegistration with mount() + openapi
```

## Wiring sequence (app.ts)

`createSiteApp(config)` follows the same sequence as `src/reference/app.ts`:

1. `resetSurfaces()` -- clear the global registry (safe for repeated calls in tests)
2. Register all `builtinSurfaces` (robots_txt, sitemap_xml, a2a_agent_card, mcp_server_card, oauth_discovery, api_catalog, llms_txt, link_headers, agent_homepage, human_homepage)
3. Register `siteToolInvocationSurface` (the site's own active surface)
4. Build a `configWithOverrides` that merges `renderAgentHomepage` and `renderHumanHomepage` into `config.overrides` so the builtin homepage surfaces render site-specific content
5. Create a Hono app
6. Create the backend via `createSiteBackend()`
7. Call `mountAll(honoAdapter(app), { backend, config: configWithOverrides, telemetry, resolvePrincipal })` -- this validates tool references, wires dispatch/fail/principal into the adapter, and mounts every enabled surface (including agent_homepage which serves GET /) with tracing

The homepage is now a builtin surface (`agent_homepage`) with full tracing and catalog presence. The site overrides the stock renderer via `config.overrides`.

## Backend (backend.ts)

`createSiteBackend()` returns a `Backend` with:

| Tool | Handler | Description |
|---|---|---|
| `list_surfaces` | `listSurfacesHandler` | Calls `listSurfaces()` from the registry. Accepts optional `{ category }` to filter by `standard`, `emerging`, or `speculative`. Returns `SurfaceMetadata[]`. |
| `get_surface` | `getSurfaceHandler` | Calls `listSurfaces()` and finds by `pattern_id`. Throws `ValidationError` if `pattern_id` is missing or not found (maps to 400 problem+json via the library's error taxonomy). Returns a single `SurfaceMetadata`. |

Both descriptors carry `readOnlyHint: true` and `openWorldHint: false` annotations. The descriptors are the source of truth for the MCP server card's tool listing and the A2A agent card's skills array.

## Handlers (handlers/*.ts)

Each handler is a plain `ToolHandler` function (the unparameterized form, with `call.args` cast at runtime). This avoids a contravariance issue: `ToolHandler<{ category?: string }>` is not assignable to `Record<string, ToolHandler>` because `ToolHandler` is contravariant on `TArgs`. The reference `mirrorHandler` uses the same pattern.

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

## Homepage (homepage.ts)

The homepage is served by two builtin library surfaces: `agent_homepage` (active, owns `GET /`) and `human_homepage` (declaration-only, appears in the catalog). The `agent_homepage` surface checks `?view=human` and delegates to the human renderer when present.

The site overrides both stock renderers via `config.overrides`:

- `renderAgentHomepage(config)` -- agent-focused page explaining "this is the eloquentsurfaces catalog site" with tool invocation examples, discovery endpoint listing, and the full surface registry in a structured format
- `renderHumanHomepage(config)` -- styled HTML page with discovery links bar, surface catalog table, and curl examples for both tool endpoints

Both are `(config: SurfacesConfig) => string` functions passed through `config.overrides.agent_homepage` and `config.overrides.human_homepage`. If a host does not provide overrides, the builtin surfaces fall back to stock renderers that generically describe eloquentsurfaces features.

Minimal inline CSS, no external dependencies, no client-side JavaScript.

## Entry point (index.ts)

Reads `PORT` (default 3000) and `BASE_URL` (default `http://localhost:$PORT`) from environment variables, creates the app, and starts the `@hono/node-server`. Prints all available endpoints to stderr on startup.

## Running

```sh
# From the repo root -- builds the library first, then starts the site
npm run site

# Or manually:
npm run build
cd site && npm install && npm start

# Dev mode with file watching:
cd site && npm run dev
```

## Endpoints

### Builtin discovery surfaces (from the library)

| Endpoint | Surface |
|---|---|
| `GET /robots.txt` | robots_txt |
| `GET /sitemap.xml` | sitemap_xml |
| `GET /.well-known/agent.json` | a2a_agent_card |
| `GET /.well-known/mcp.json` | mcp_server_card |
| `GET /.well-known/oauth-authorization-server` | oauth_discovery |
| `GET /api/surfaces` | surface_catalog |
| `GET /api/openapi` | api_catalog |
| `GET /llms.txt` | llms_txt |
| `GET /` | agent_homepage (default agent view) |
| `GET /?view=human` | agent_homepage routes to human_homepage renderer |
| `* (all requests)` | link_headers (pass-through) |

### Site-specific

| Endpoint | Purpose |
|---|---|
| `POST /api/tools/list_surfaces` | Tool: query surface catalog |
| `POST /api/tools/get_surface` | Tool: get one surface by pattern_id |

## Telemetry

Every request emits a `surface_activation` event to stdout as JSON. The default sink (`defaultSink`) is `console.log(JSON.stringify(event))`. Each event includes `surface_id`, `method`, `path`, `status`, `latency_ms`, `client_type`, `tool` (for tool-routing surfaces), `outcome` (`ok`/`rejected`/`error`), and `site_id`.

Tool invocations produce events with `tool: "list_surfaces"` or `tool: "get_surface"`. The `link_headers` pass-through produces its own event on every request where it acts (adds `Link` headers). Homepage requests (both `GET /` and `GET /?view=human`) produce events with `surface_id: "agent_homepage"` -- the query param toggle is a view concern within one route, not a separate telemetry identity.

## Error handling

- `ValidationError` thrown by handlers maps to HTTP 400 with `application/problem+json` body and `outcome: "rejected"` in telemetry
- Unknown throws caught by the tracer produce 500 with `outcome: "error"`
- The `edgeErrorHandler` on the Hono app catches anything that escapes the surface layer entirely (last resort)

## Design choices to remember

**Why `file:..` and not a published package?** The site lives inside the repo and tracks the library at head. `npm install` symlinks it. No version drift, no publish step during development.

**Why tsx instead of a build step?** The site is a deployable demo, not a distributable library. tsx runs TypeScript directly with no `outDir`, no source maps to manage, no stale `dist/` to clean. `tsc --noEmit` catches type errors without producing output.

**Why unparameterized `ToolHandler` with runtime casts?** The `Backend.handlers` record is typed `Record<string, ToolHandler>` where `ToolHandler` defaults to `ToolHandler<unknown>`. Because `ToolHandler` is contravariant on `TArgs`, a `ToolHandler<{ category?: string }>` is not assignable to `ToolHandler<unknown>`. Casting `call.args` inside the handler body is the pragmatic fix -- it matches the reference `mirrorHandler` pattern and avoids leaking generics into the Backend type.

**Why are there two homepage surfaces?** `agent_homepage` is an active surface that owns `GET /` and serves both views. `human_homepage` is declaration-only (no `mount()`) so it appears in the surface catalog — agents discovering the service learn that a human view exists at `/?view=human`. Both share the same route; the query param is a view concern, not a routing concern, so telemetry traces as `agent_homepage` for all homepage requests.

**How do homepage overrides work?** Both surfaces check `config.overrides.agent_homepage` and `config.overrides.human_homepage` for `(config: SurfacesConfig) => string` render functions. If present, the override is called instead of the stock renderer. This lets hosts describe their actual service without forking the surface code. The site passes `renderAgentHomepage` and `renderHumanHomepage` through `config.overrides`.

**Why `resetSurfaces()` at the top of `createSiteApp`?** The library's registry is a global singleton. Without the reset, calling `createSiteApp` twice (in tests, or if the module is re-imported) would throw "Surface already registered" errors. The reference app does the same thing.
