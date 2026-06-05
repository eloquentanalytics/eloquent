# Service activation

One build, one start command, and an environment variable that decides which service wakes up. Every deployed service runs the identical monorepo artifact. What differs between the polls box, the complete box, and the surfaces box is the value of `ELOQUENT_SERVICE`. This document specifies the activation contract and shows how surfaces is consumed two different ways: as a standalone website and as the frontend that complete builds on top of.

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

Complete is a different service that imports the same surfaces library, then changes two things. It swaps the human-facing websites for its own completion frontend, and it registers its own `complete` tool into the backend. Complete is the process that listens. Surfaces here is plumbing, not a separate deployment.

The wiring mirrors `createSiteApp`. The differences are the homepage overrides and the backend.

```ts
// lib/complete/src/service.ts
import { Hono } from "hono";
import { honoAdapter } from "eloquentsurfaces/hono";
import {
  builtinSurfaces, mountAll, registerSurface, resetSurfaces, defaultSink,
} from "eloquentsurfaces";
import type { Backend, Principal, SurfacesConfig } from "eloquentsurfaces";
import { createCompleteBackend } from "./complete-backend.js";   // wraps the existing handler
import { renderCompleteHome } from "./frontend.js";

export default {
  name: "complete" as const,
  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    resetSurfaces();
    for (const s of builtinSurfaces) registerSurface(s);

    // Keep the agent-facing surfaces from the library. Replace the HUMAN
    // homepage with complete's own UI; the completion product owns that page.
    const config: SurfacesConfig = {
      serviceName: "Eloquent Complete",
      baseUrl: env.BASE_URL ?? "https://complete.eloquentanalytics.com",
      overrides: { human_homepage: renderCompleteHome },
    };

    // The backend carries the surface catalog tools AND complete's own tool.
    const backend: Backend = createCompleteBackend(env);

    const app = new Hono();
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

Two ideas do the work here. Overriding `human_homepage` through `config.overrides` is the supported way to swap the human website, the same hook the standalone site uses to inject its own pages. Putting the `complete` handler into the backend's `handlers` map (with a matching descriptor) is how the new tool joins the surface routing, so an agent that hits the completion surface gets dispatched to complete's logic while the catalog and discovery surfaces keep working.

The phrase "swaps the human websites out" maps to exactly one override entry. The phrase "wires in its own complete tool" maps to one extra entry in the backend's handler map. Everything else complete inherits from the library.

## How a request flows

For the surfaces box, a browser hits `/` and gets the catalog homepage, while an agent hits `/api/tools/list_surfaces` and gets the surface database. For the complete box, a browser hits `/` and gets complete's completion UI instead, while an agent that triggers the completion surface is dispatched to the `complete` handler in the backend. Same middleware, same routing, different homepage and one extra tool.

## Service mapping

Every container shares one build and one start command. They differ only by `ELOQUENT_SERVICE` and the attached domain. See `docker-compose.yml` for the concrete services and `Caddyfile` for the subdomain routing.

```
container        ELOQUENT_SERVICE   domain
surfaces         surfaces           surfaces.eloquentanalytics.com
complete         complete           complete.eloquentanalytics.com
polls            polls              polls + poll.eloquentanalytics.com
account          account            account.eloquentanalytics.com
```

Because the artifact is identical, promoting a build that passed on one container to another is just a redeploy with a different selector. There is no per-service image to keep in sync.

## What has to be built

The contract above needs three small files plus a root entry and a root build that ties the workspaces together.

- Add `lib/polls/src/service.ts`, `lib/surfaces/src/service.ts`, and `lib/complete/src/service.ts`, each default-exporting a `ServiceModule`. Polls and surfaces are thin wrappers over code that already exists. Complete needs its `createCompleteBackend` and a `renderCompleteHome` page.
- Add the root `src/main.ts` selector and a `src/types.ts` holding `ServiceModule`.
- Add a root `package.json` with npm workspaces over `lib/*` so one `npm ci && npm run build` installs and builds every service, and so complete can resolve `eloquentsurfaces` as a workspace dependency. This is the point where workspaces start paying for themselves, because there is now a single artifact that imports across service boundaries.

Until the root entry exists the Blueprint cannot start, so this is the next implementation step rather than something already wired.
