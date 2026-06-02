# eloquentsurfaces

A framework-neutral TypeScript library for **agent-facing surfaces**: thin, traced, pluggable middleware that catches an inbound request, optionally normalizes it into a `tool_call`, routes that call to a backend handler, and emits one activation event saying who hit which surface, how, and when.

The library owns the spine and the telemetry. Your application supplies the backend handlers and any concrete surfaces.

```
inbound request -> [surface: match + (optional) translate] -> (optional) tool call -> backend handler -> response
                        |
                        +-> activation event (who hit which surface, how, when)
```

## Two layers

Surfaces and tools sit on opposite sides of the `tool_call` boundary, and stay separate:

- A **surface** is traced middleware on the request side. It matches a path/method, may build a `ToolCall`, and is attributed in the activation stream.
- A **tool** is a `ToolHandler` on `Backend.handlers`. It receives a `ToolCall` and returns plain data — no HTTP, no path matcher, not itself traced (it's attributed via the `tool` field on the surface's event).

Many surfaces can route to one tool; one surface can choose among many tools; you can swap the whole backend (in-process today, a remote service tomorrow via `httpProxyHandler`) without touching a surface.

## Entry points

| Import | Contains | Framework dep |
| --- | --- | --- |
| `eloquentsurfaces` | core API: registry, telemetry, dispatch, error taxonomy, built-in surfaces | none |
| `eloquentsurfaces/hono` | `honoAdapter` | Hono |
| `eloquentsurfaces/reference` | `createReferenceApp` (deployable demo wired to `mirror` + `llm`) | Hono |

The core (and the built-in surfaces) import no web framework.

## Wiring it into a host

```ts
import { Hono } from "hono";
import {
  builtinSurfaces,
  mountAll,
  registerSurface,
  type Backend,
  type ToolCall,
} from "eloquentsurfaces";
import { honoAdapter } from "eloquentsurfaces/hono";

// 1. Implement a Backend: tool name -> handler, plus canonical descriptors.
const backend: Backend = {
  handlers: {
    poll_question: async (call: ToolCall, ctx) => {
      // call executePoll(...) etc. Return plain data, never a Response.
      return { winner: "option-a" };
    },
  },
  descriptors: {
    poll_question: {
      name: "poll_question",
      description: "Run a multi-model consensus poll.",
      inputSchema: { type: "object", properties: { question: { type: "string" } } },
    },
  },
};

// 2. Register the library's discovery surfaces + your own.
for (const surface of builtinSurfaces) registerSurface(surface);
registerSurface({
  metadata: { /* SurfaceMetadata */ },
  tools: ["poll_question"], // referenced BY NAME; validated against backend.handlers
  mount(router) {
    router.post("/api/poll", async (ctx) => {
      const args = await ctx.jsonBody();
      const { response } = await ctx.dispatch({
        tool: "poll_question",
        args,
        surface_id: "canonical_api",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return response;
    });
  },
});

// 3. Mount everything onto your framework via the adapter.
const app = new Hono();
mountAll(honoAdapter(app), {
  backend,
  config: { serviceName: "My Service", baseUrl: "https://api.example.com" },
  telemetry: (event) => console.log(JSON.stringify(event)), // or Axiom/PostHog/...
  enable: ["robots_txt", "sitemap_xml", "mcp_server_card", "canonical_api"], // optional allowlist
  resolvePrincipal: async (ctx) => ({ kind: "anonymous" }), // your auth
});
```

### dispatch: the request -> tool_call -> backend leg

A surface calls `ctx.dispatch(call)` from inside its mounted handler. The library resolves `backend.handlers[call.tool]` (throws `ToolNotFoundError` if missing), stamps `call.tool` into the activation event, invokes the handler, and presents the result (JSON 200 by default, or a per-tool `presenter`). Two modes:

- **Delegated (default):** `return (await ctx.dispatch(call)).response;`
- **Surface-presented:** read `(await ctx.dispatch(call)).result` and build your own `Response`.

Errors thrown anywhere in a surface are mapped to RFC 9457 `problem+json` by `commonErrorHandler` **inside the traced wrapper**, so `status` and `outcome` are correct before the activation event is emitted.

## Surfaces: three shapes

1. **Active (has `mount`)** — contributes traced middleware. Terminal (serves a response) or pass-through (decorates and calls `next()`). Always emits, except a pass-through only emits when it actually *acts* (the wrapper auto-detects a status/header change across `next()`; force it with `ctx.markActivated()`).
2. **Declaration-only (no `mount`)** — carries metadata (and optional inline `tools`/`openapi`) so a capability shows up in `/api/surfaces`, MCP listing, and llms.txt. Registers no middleware, emits no event.
3. Built-in discovery surfaces (`robots_txt`, `sitemap_xml`, `oauth_discovery`, `api_catalog`, `mcp_server_card`, `a2a_agent_card`, `llms_txt`, `link_headers`) are active surfaces configured by data — served through the same traced pipeline as everything else. No static fast path.

## Telemetry

Every activation emits a `SurfaceActivationEvent` (request_id, surface_id, client classification, fingerprint, latency, `tool`, `surface_role`, `outcome`, `site_id`). The sink is pluggable; default is JSON-to-stdout. `classifyUserAgent`, `computeVisitorFingerprint`, and `generateRequestId` are exported.

## Try the reference app

```bash
npm install
npm run example   # serves the full fleet on http://localhost:8787 with mirror + llm
```

```bash
curl localhost:8787/robots.txt
curl localhost:8787/.well-known/agent.json
curl localhost:8787/api/surfaces
curl -X POST localhost:8787/api/echo -d '{"hello":"world"}'      # -> mirror tool
curl -X POST localhost:8787/api/complete -d '{"prompt":"hi"}'    # -> llm tool
```

Each request prints a `surface_activation` event. Set `OPENAI_API_KEY` to make `llm` hit a real model instead of fabricating.

## Scripts

- `npm run build` — compile to `dist/`
- `npm test` — run the vitest suite
- `npm run example` — start the reference deployment
