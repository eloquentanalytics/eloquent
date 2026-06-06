# Service activation

One build, one start command, and an environment variable that decides which service wakes up. Every deployed service runs the identical monorepo artifact. What differs between the polls box, the complete box, and the surfaces box is the value of `ELOQUENT_SERVICE`. This document specifies the activation contract and shows how surfaces is consumed two different ways: as a standalone website, and as the agent/discovery face that a service container exposes alongside its API and its own human SPA — all three served from one process on one origin.

This refines the composition root sketched in `MONOREPO_SPEC.md`. That document allowed a deployment to merge several backends and proxy across boxes. The model here is narrower and is the one we are building first. A deployment activates exactly one service.

## The activation contract

Each service exposes a factory with the same shape. The factory builds a ready-to-serve app and does not bind a port itself. Binding belongs to the composition root.

```ts
// lib/<service>/src/service.ts
import type { Hono } from "hono";

export interface ServiceModule {
  name: "polls" | "complete" | "surfaces";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono> | Hono;
}

declare const _default: ServiceModule;
export default _default;
```

Three services, three modules, one rule each. The polls module wraps the existing polls Hono app. The surfaces module returns the standalone catalog site. The complete module imports the surfaces library, reshapes it, and returns its own app.

## The composition root

A single entrypoint at the repo root reads the selector, lazily imports only the chosen module, builds its app, and serves it. The other services' code never loads, so their dependencies and side effects stay dormant in that process.

```ts
// src/main.ts
import { serve } from "@hono/node-server";
import type { ServiceModule } from "./types.js";

const name = process.env.ELOQUENT_SERVICE;
const port = parseInt(process.env.PORT ?? "3000", 10);

const registry: Record<string, () => Promise<{ default: ServiceModule }>> = {
  polls:    () => import("../lib/polls/src/service.js"),
  complete: () => import("../lib/complete/src/service.js"),
  surfaces: () => import("../lib/surfaces/src/service.js"),
};

const load = registry[name ?? ""];
if (!load) {
  throw new Error(`ELOQUENT_SERVICE must be one of ${Object.keys(registry).join(", ")}, got: ${name}`);
}

const mod = (await load()).default;
const app = await mod.createApp(process.env);
serve({ fetch: app.fetch, port }, () => console.log(`${mod.name} listening on :${port}`));
```

The dynamic import is the activation mechanism. Selecting `complete` pulls in the completion code and the surfaces library it depends on, and nothing from polls. Selecting `surfaces` pulls in only the surfaces site. A typo in `ELOQUENT_SERVICE` fails loudly at boot rather than serving the wrong thing.

## Surfaces as a standalone service

The surfaces service is a fun little website backed by a database of surfaces that people can browse and query. It already exists as `lib/surfaces/site`, wired by `createSiteApp`. The surfaces module is a thin adapter over that.

```ts
// lib/surfaces/src/service.ts
import { createSiteApp } from "../site/app.js";

export default {
  name: "surfaces" as const,
  createApp(env: NodeJS.ProcessEnv) {
    return createSiteApp({
      serviceName: "Eloquent Surfaces",
      baseUrl: env.BASE_URL ?? "https://surfaces.eloquentanalytics.com",
    });
  },
};
```

This is the human-facing product. It registers `builtinSurfaces`, serves the human and agent homepages, exposes `robots.txt`, `sitemap.xml`, the agent and MCP cards, and the `list_surfaces` and `get_surface` tools against the catalog backend.

## Complete consuming surfaces

Complete is a different service that imports the same surfaces library and registers its own `complete` tool into the backend. It is the single process that listens on the service host, and it wears three faces from that one process: the agent/discovery surfaces from the library (the stock agent homepage at `/`, the discovery endpoints, the catalog tools), the completion API under `/v1/*`, and its own human web app — a static SPA — served under `/app`. Surfaces here is plumbing, not a separate deployment, and neither is the app.

```ts
// lib/complete/src/service.ts
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { honoAdapter } from "eloquentsurfaces/hono";
import {
  builtinSurfaces, mountAll, registerSurface, resetSurfaces, defaultSink,
} from "eloquentsurfaces";
import type { Backend, Principal, SurfacesConfig } from "eloquentsurfaces";
import { createCompleteBackend } from "./complete-backend.js";   // wraps the existing handler

export default {
  name: "complete" as const,
  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    resetSurfaces();
    for (const s of builtinSurfaces) registerSurface(s);

    // Keep the agent-facing surfaces from the library, including the stock
    // agent homepage at /. The human app is NOT rendered in this process as a
    // string; it is a static SPA this same process serves under /app (below).
    // The agent homepage's "switch to human view" link points at that path.
    const config: SurfacesConfig = {
      serviceName: "Eloquent Complete",
      baseUrl: env.BASE_URL ?? "https://complete.eloquentanalytics.com",
      humanAppPath: "/app",
    };

    // The backend carries the surface catalog tools AND complete's own tool.
    const backend: Backend = createCompleteBackend(env);

    const app = new Hono();

    // The human SPA: the built /dist served under /app, with an index fallback
    // so client-side routes (/app/run/123) resolve to the SPA shell.
    app.use("/app/*", serveStatic({ root: "./web/dist", rewriteRequestPath: (p) => p.replace(/^\/app/, "") }));
    app.get("/app", (c) => c.redirect("/app/"));

    // The agent/discovery surfaces and the /v1 API mount last and own /.
    mountAll(honoAdapter(app), {
      backend,
      config,
      telemetry: defaultSink,
      resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
    });
    return app;
  },
};
```

Putting the `complete` handler into the backend's `handlers` map (with a matching descriptor) is how the new tool joins the surface routing, so an agent that hits the completion surface gets dispatched to complete's logic while the catalog and discovery surfaces keep working. Everything else complete inherits from the library.

What complete does **not** do is render a human product UI as an HTML string. An earlier draft of this spec swapped the human website by overriding `human_homepage` through `config.overrides` with a `renderCompleteHome` page built on the server. That is superseded: the human app is a real client-rendered frontend with its own build, so the process serves its static `/dist` rather than returning a string.

## The human app rides in the service container

The completion product (the prompt box, the responses grid, the synthesis panel) is a built single-page app. It is **not** a separate deployment. Each service has exactly one container, and that container serves its own app's static `/dist` under `/app` alongside the agent face and the API. Because it is one process on one origin, the SPA's calls to `/v1/*` are same-origin by construction — no CORS, no cross-container hop, no extra reverse-proxy rule. Caddy keeps doing plain subdomain routing; it never has to know `/app` exists.

This makes every service uniform: `/` is the agent/discovery face, `/v1/*` is the API, `/app` is the human SPA, all from one image and one selector.

One constraint follows from serving the app under a sub-path: the SPA must be **built with a matching base path** (`/app`) so its own asset requests (`/app/assets/*.js`) resolve. Build with `base: "/app/"` (Vite) or the framework equivalent; the static handler above rewrites `/app/*` onto the `web/dist` tree and falls back to the SPA shell for client-side routes.

## How a request flows

For the surfaces box, a browser hits `/` and gets the catalog homepage, while an agent hits `/api/tools/list_surfaces` and gets the surface database.

For the complete box there is no user-agent sniffing at `/`. Every visitor — human or agent — that hits `/` gets the same stock agent homepage; the surfaces homepage decides content on the request path and query, not on the client. An agent that triggers the completion surface is dispatched to the `complete` handler in the backend. A human reads the agent homepage, follows the "I'm a human" link to `/app`, and the **same** process serves the SPA from its static `/dist`. The SPA then calls `/v1/*` on the same origin. One host, one container, one origin — three faces.

## Service mapping

Every container shares one build and one start command. They differ only by `ELOQUENT_SERVICE` and the host they answer on. There is exactly one container per service; each one serves its own agent face, API, and human SPA from a single origin. See `docker-compose.yml` for the concrete services and `Caddyfile` for the subdomain routing.

```
container   ELOQUENT_SERVICE   host                                faces on this one origin
surfaces    surfaces           surfaces.eloquentanalytics.com      / (catalog), tools
complete    complete           complete.eloquentanalytics.com      / (agent), /v1 (API), /app (SPA)
polls       polls              polls + poll.eloquentanalytics.com  / (agent), API, /app (SPA)
account     account            account.eloquentanalytics.com       / (agent), API, /app (SPA)
```

Caddy stays plain subdomain routing — one host, one upstream. The three faces are split inside the service process by path (`/`, `/v1/*`, `/app/*`), not by the proxy. Because they share an origin, the SPA's API calls need no CORS.

Because the artifact is identical, promoting a build that passed on one container to another is just a redeploy with a different selector. There is no per-service image to keep in sync.

## What has to be built

The contract above needs three small files plus a root entry and a root build that ties the workspaces together.

- Add `lib/polls/src/service.ts`, `lib/surfaces/src/service.ts`, and `lib/complete/src/service.ts`, each default-exporting a `ServiceModule`. Polls and surfaces are thin wrappers over code that already exists. Complete needs its `createCompleteBackend`. It does not need a `renderCompleteHome` page — the human product is a static SPA served from `web/dist`, not a server-rendered string.
- Add the root `src/main.ts` selector and a `src/types.ts` holding `ServiceModule`.
- Add a root `package.json` with npm workspaces over `lib/*` so one `npm ci && npm run build` installs and builds every service, and so complete can resolve `eloquentsurfaces` as a workspace dependency. This is the point where workspaces start paying for themselves, because there is now a single artifact that imports across service boundaries.

For each service that has a human product, the app side needs its own pieces — but no extra container:

- A built frontend under `lib/<service>/web` configured with `base: "/app/"`, whose build output (`web/dist`) is bundled into the image so the service process can serve it as static files under `/app`.
- A static-file mount in the service's `createApp` (`serveStatic` over `web/dist`, rewriting `/app/*` and falling back to the SPA shell for client-side routes).
- A change in the surfaces library so the agent homepage's "switch to human view" link targets the configured `humanAppPath` (default `/app`) instead of `/?view=human`. The stock `?view=human` page can remain as a lightweight fallback, but the real human experience is the SPA at `/app`.
- A root build step that runs each service's frontend build (`web` → `web/dist`) before the image is assembled, so the static assets exist at runtime.

Until the root entry exists the Blueprint cannot start, so this is the next implementation step rather than something already wired.
