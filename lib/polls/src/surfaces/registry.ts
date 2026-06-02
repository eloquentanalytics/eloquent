import type { Hono, MiddlewareHandler } from "hono";
import { createSurfaceActivationMiddleware } from "../lib/surface-events.js";

/** Who typically uses this surface: end users, programmatic agents, or browser-driven automation. */
export type SurfaceUserType = "human" | "coding_agent" | "browser_agent";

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

export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
  mount?: (app: Hono) => void;
  openapi?: Record<string, object>;
}

const registry = new Map<string, SurfaceRegistration>();

/** Duplicate pattern_id overwrites when VITEST is set so vi.resetModules() can reload the app graph. */
export function registerSurface(reg: SurfaceRegistration): void {
  const id = reg.metadata.pattern_id;
  if (registry.has(id) && !process.env.VITEST) {
    throw new Error(`Surface already registered: ${id}`);
  }
  registry.set(id, reg);
}

export function listSurfaces(): SurfaceMetadata[] {
  return Array.from(registry.values()).map((r) => r.metadata);
}

export function collectOpenApiPaths(): Record<string, object> {
  const paths: Record<string, object> = {};
  for (const reg of registry.values()) {
    if (reg.openapi) {
      Object.assign(paths, reg.openapi);
    }
  }
  return paths;
}

export function generateSurfacesMarkdown(): string {
  const surfaces = Array.from(registry.values()).map((r) => r.metadata);

  const categories: Record<string, SurfaceMetadata[]> = {
    standard: [],
    emerging: [],
    speculative: [],
  };
  for (const s of surfaces) {
    categories[s.category].push(s);
  }

  let md = `## Discovery & Interaction Surfaces\n\n`;
  md += `Eloquent Poll exposes ${surfaces.length} interaction surfaces — different ways for agents and\n`;
  md += `developers to discover, invoke, and integrate the service.\n`;

  const labels: Record<string, string> = {
    standard: "Standard",
    emerging: "Emerging",
    speculative: "Speculative",
  };

  for (const cat of ["standard", "emerging", "speculative"]) {
    const items = categories[cat];
    if (items.length === 0) continue;
    md += `\n### ${labels[cat]}\n`;
    for (const s of items) {
      const arts = s.artifacts.join(", ");
      const refs = s.standard_refs ? ` [${s.standard_refs.join(", ")}]` : "";
      md += `- **${s.pattern_id}**${refs} — ${s.description} (${arts})\n`;
    }
  }

  return md;
}

/**
 * Create a proxy around a Hono app that prepends activation middleware to every
 * route handler registered through it. This ensures each surface's routes emit
 * activation events without leaking middleware to other surfaces.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function createActivationProxy(target: Hono, mw: MiddlewareHandler): Hono {
  const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch", "options"]);

  return new Proxy(target, {
    get(obj: any, prop: string | symbol) {
      if (typeof prop === "string" && HTTP_METHODS.has(prop)) {
        return (path: string, ...handlers: any[]) => {
          return obj[prop](path, mw, ...handlers);
        };
      }

      if (prop === "route") {
        return (basePath: string, subApp: any) => {
          // Re-register each sub-app route on the main app with activation middleware.
          // Skip method "ALL" entries (middleware from use()) to avoid double-firing.
          const routes = subApp.routes as Array<{ method: string; path: string; handler: any }>;
          const seen = new Set<string>();
          for (const r of routes) {
            const fullPath = basePath === "/" ? r.path : basePath.replace(/\/$/, "") + r.path;
            const key = `${r.method}:${fullPath}`;
            if (r.method !== "ALL" && !seen.has(key)) {
              seen.add(key);
              obj.on(r.method, fullPath, mw);
            }
            obj.on(r.method, fullPath, r.handler);
          }
          return obj;
        };
      }

      return obj[prop];
    },
  }) as Hono;
}

export function mountAllSurfaces(app: Hono): void {
  // Mount the catalog endpoint
  app.get("/api/surfaces", (c) => {
    return c.json(listSurfaces());
  });

  // Mount each surface that has routes, wrapped with activation logging
  for (const reg of registry.values()) {
    if (reg.mount) {
      const proxy = createActivationProxy(app, createSurfaceActivationMiddleware(reg.metadata));
      reg.mount(proxy);
    }
  }
}
