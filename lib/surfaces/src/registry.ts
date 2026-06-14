/**
 * Surface registry + lifecycle. Reimplemented from the reference
 * src/surfaces/registry.ts with all Hono types removed: mountAll threads config
 * into every MountContext, applies the `enable` allowlist, validates tool
 * references, and wraps every registration with the neutral tracer.
 */

import { defaultSink } from "./telemetry.js";
import { traceTerminal, tracePassthrough, type TraceServices } from "./tracer.js";
import type {
  Backend,
  ConfigurableRouter,
  Handler,
  MountAllOptions,
  Presenter,
  Principal,
  RequestContext,
  SurfaceMetadata,
  SurfaceRegistration,
  SurfaceRouter,
  ToolDescriptor,
} from "./types.js";

const registry = new Map<string, SurfaceRegistration>();

/** The backend wired at mount time. Read by collectTools() as source of truth. */
let currentBackend: Backend | undefined;

/** Duplicate pattern_id overwrites when VITEST is set so test reloads can re-register. */
export function registerSurface(reg: SurfaceRegistration): void {
  const id = reg.metadata.pattern_id;
  if (registry.has(id) && !process.env.VITEST) {
    throw new Error(`Surface already registered: ${id}`);
  }
  registry.set(id, reg);
}

/** Test/host helper: clear all registrations. */
export function resetSurfaces(): void {
  registry.clear();
  currentBackend = undefined;
}

export function listSurfaces(): SurfaceMetadata[] {
  return Array.from(registry.values()).map((r) => r.metadata);
}

export function collectOpenApiPaths(): Record<string, object> {
  const paths: Record<string, object> = {};
  for (const reg of registry.values()) {
    if (reg.openapi) Object.assign(paths, reg.openapi);
  }
  return paths;
}

function isDescriptorArray(tools: SurfaceRegistration["tools"]): tools is ToolDescriptor[] {
  return Array.isArray(tools) && tools.length > 0 && typeof tools[0] !== "string";
}

/**
 * Gather canonical tool descriptors for MCP/tool-search. Reads
 * Backend.descriptors as source of truth, falling back to inline descriptors on
 * declaration-only surfaces. De-duped by tool name; backend descriptors win.
 */
export function collectTools(): ToolDescriptor[] {
  const byName = new Map<string, ToolDescriptor>();

  // Inline fallbacks from declaration-only surfaces.
  for (const reg of registry.values()) {
    if (isDescriptorArray(reg.tools)) {
      for (const d of reg.tools) {
        if (!byName.has(d.name)) byName.set(d.name, d);
      }
    }
  }

  // Backend descriptors win.
  if (currentBackend?.descriptors) {
    for (const [name, d] of Object.entries(currentBackend.descriptors)) {
      byName.set(name, d);
    }
  }

  return Array.from(byName.values());
}

export function generateSurfacesMarkdown(serviceName = "This service"): string {
  const surfaces = Array.from(registry.values()).map((r) => r.metadata);

  const categories: Record<string, SurfaceMetadata[]> = { standard: [], emerging: [], speculative: [] };
  for (const s of surfaces) categories[s.category]?.push(s);

  let md = `## Discovery & Interaction Surfaces\n\n`;
  md += `${serviceName} exposes ${surfaces.length} interaction surfaces — different ways for agents and\n`;
  md += `developers to discover, invoke, and integrate the service.\n`;

  const labels: Record<string, string> = { standard: "Standard", emerging: "Emerging", speculative: "Speculative" };

  for (const cat of ["standard", "emerging", "speculative"] as const) {
    const items = categories[cat] ?? [];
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

/** Build a per-surface router that wraps every registration with the tracer. */
function scopedRouter(base: SurfaceRouter, meta: SurfaceMetadata, services: TraceServices): SurfaceRouter {
  const verb = (method: "get" | "post" | "put" | "delete" | "patch" | "options") => {
    return (path: string, ...handlers: Handler[]): void => {
      base[method](path, ...handlers.map((h) => traceTerminal(meta, h, services)));
    };
  };
  return {
    get: verb("get"),
    post: verb("post"),
    put: verb("put"),
    delete: verb("delete"),
    patch: verb("patch"),
    options: verb("options"),
    use: (path, mw) => base.use(path, tracePassthrough(meta, mw, services)),
  };
}

const CATALOG_META: SurfaceMetadata = {
  pattern_id: "surface_catalog",
  category: "standard",
  user_types: ["coding_agent", "human"],
  description: "Machine-readable catalog of every registered surface",
  user_story:
    "As an agent exploring this service, I fetch /api/surfaces to enumerate every available surface and how to detect/invoke it, because one catalog beats probing endpoints blindly.",
  artifacts: ["GET /api/surfaces"],
  detection_rule: "GET request to /api/surfaces",
};

const OPENAPI_META: SurfaceMetadata = {
  pattern_id: "openapi_document",
  category: "standard",
  user_types: ["coding_agent"],
  description: "Aggregated OpenAPI 3 document covering every registered surface",
  user_story:
    "As a coding agent integrating a service, I fetch /api/openapi to get a single OpenAPI document describing every endpoint this process exposes, so I can generate a client without crawling.",
  artifacts: ["GET /api/openapi"],
  detection_rule: "GET request to /api/openapi",
};

export function mountAll(router: SurfaceRouter, opts: MountAllOptions): void {
  const { backend, config } = opts;
  const sink = opts.telemetry ?? defaultSink;
  const presenters: Record<string, Presenter> = opts.presenters ?? {};
  const resolvePrincipal =
    opts.resolvePrincipal ?? (async (): Promise<Principal> => ({ kind: "anonymous" }));
  const siteId = config.siteId ?? config.serviceName;

  currentBackend = backend;

  // Wire request-time services into the adapter so dispatch()/fail()/principal work.
  const configurable = router as Partial<ConfigurableRouter>;
  if (typeof configurable.configure === "function") {
    configurable.configure({ backend, presenters, resolvePrincipal });
  }

  const enableList = opts.enable ?? config.enable;
  const enabled = enableList ? new Set(enableList) : undefined;
  const isEnabled = (id: string): boolean => !enabled || enabled.has(id);

  // Fail fast: every tool a surface references by name must resolve to a handler.
  for (const reg of registry.values()) {
    if (!isEnabled(reg.metadata.pattern_id)) continue;
    if (Array.isArray(reg.tools) && !isDescriptorArray(reg.tools)) {
      for (const name of reg.tools as string[]) {
        if (!backend.handlers[name]) {
          throw new Error(
            `Surface "${reg.metadata.pattern_id}" references unknown tool "${name}" (no Backend.handlers entry).`,
          );
        }
      }
    }
  }

  const services: TraceServices = { sink, siteId, logger: opts.logger };

  // Catalog endpoint — itself a traced surface (no unwrapped registration path).
  scopedRouter(router, CATALOG_META, services).get("/api/surfaces", (ctx: RequestContext) =>
    ctx.json(listSurfaces()),
  );

  // Aggregated OpenAPI 3 document — also a traced surface, also unregistered
  // (the catalog and the openapi doc are intrinsic to mountAll, not optional
  // surfaces a host can disable). Per-surface `openapi:` fragments contribute
  // to the `paths` map via collectOpenApiPaths(); we wrap them in a minimal
  // valid OpenAPI 3 envelope so the response is a usable spec, not just a
  // bag of operation objects.
  scopedRouter(router, OPENAPI_META, services).get("/api/openapi", (ctx: RequestContext) => {
    const base = config.baseUrl.replace(/\/$/, "");
    return ctx.json({
      openapi: "3.0.3",
      info: {
        title: config.serviceName,
        version: "1.0.0",
        ...(config.contact ? { contact: { email: config.contact } } : {}),
      },
      servers: [{ url: base }],
      paths: collectOpenApiPaths(),
    });
  });

  // Mount each enabled active surface.
  for (const reg of registry.values()) {
    if (!reg.mount || !isEnabled(reg.metadata.pattern_id)) continue;
    const scoped = scopedRouter(router, reg.metadata, services);
    reg.mount(scoped, { backend, config });
  }
}
