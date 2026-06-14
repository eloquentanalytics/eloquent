/**
 * documentSurface — factory for the "Category-B" surface shape.
 *
 * Most shipped active surfaces are identical in shape: a metadata literal, one
 * GET route that builds a document body and stamps a Content-Type + a one-day
 * Cache-Control, and an `openapi` stanza that is 90% boilerplate (an
 * operationId/summary/description, `tags: ["Discovery"]`, and a single 200
 * response wrapping one content-type). This factory removes that boilerplate so
 * a caller supplies only the genuinely unique parts.
 *
 * It is framework-neutral and dependency-free: it imports only the type
 * contract from `../types.js`, never a web framework or a service-local config
 * singleton. The body builder reads `cfg.baseUrl` / `cfg.serviceName` from the
 * MountContext config it is handed, so any host can consume the factory.
 *
 * The returned value is a plain `SurfaceRegistration` — there is no new runtime
 * type and no new registration path. A surface built here registers, mounts,
 * traces, and contributes its openapi fragment exactly like a hand-written
 * twin. See spec/SPEC.md → domain_model → surface_factory.
 */

import type {
  RequestContext,
  SurfaceMetadata,
  SurfaceRegistration,
  SurfaceRouter,
  SurfacesConfig,
} from "../types.js";

/** Default Cache-Control the Category-B document surfaces share. */
const DEFAULT_CACHE_CONTROL = "public, max-age=86400";

/** The fields needed to synthesize the canonical OpenAPI Discovery stanza. */
export interface DocumentOpenApiSpec {
  operationId: string;
  summary: string;
  description: string;
  /** 200-response description. Defaults to `summary`. */
  responseDescription?: string;
  /** OpenAPI tags. Defaults to `["Discovery"]`. */
  tags?: string[];
}

export interface DocumentSurfaceSpec {
  /** The full SurfaceMetadata literal — passed through verbatim (no rewriting). */
  metadata: SurfaceMetadata;

  /** The single served path, e.g. "/.well-known/api-catalog". */
  path: string;

  /** Response media type, e.g. "application/linkset+json", "text/plain; charset=utf-8". */
  contentType: string;

  /**
   * Cache-Control value. Defaults to "public, max-age=86400" (the value the
   * Category-B modules share). Pass `null` to omit the header entirely.
   */
  cacheControl?: string | null;

  /**
   * Builds the response body from the mount config + the live request. `cfg` is
   * the MountContext config (baseUrl, serviceName, ...) so body builders read
   * neutral config instead of importing a service-local `config` singleton. A
   * `string` return is served verbatim; any other value is JSON.stringify'd.
   */
  body: (cfg: SurfacesConfig, ctx: RequestContext) => unknown;

  /**
   * The OpenAPI stanza. Either a ready paths map (passed through unchanged), or
   * the `{ operationId, summary, description, responseDescription?, tags? }`
   * form, from which the factory synthesizes the canonical Discovery stanza.
   */
  openapi: Record<string, object> | DocumentOpenApiSpec;

  /**
   * Reserved escape hatch for the ~5 Category-B modules with a second endpoint.
   * Runs after the primary GET is mounted, against the same scoped router and
   * config. Single-route modules omit it.
   */
  extraRoutes?: (router: SurfaceRouter, cfg: SurfacesConfig) => void;
}

/** True when `openapi` is the synth-input form rather than a ready paths map. */
function isOpenApiSpec(
  openapi: DocumentSurfaceSpec["openapi"],
): openapi is DocumentOpenApiSpec {
  return typeof (openapi as DocumentOpenApiSpec).operationId === "string";
}

/** Pick the OpenAPI response schema for a content-type (string for text/xml, else object). */
function schemaForContentType(contentType: string): { type: "string" | "object" } {
  const media = contentType.split(";", 1)[0]!.trim().toLowerCase();
  const isStringLike = media.startsWith("text/") || media === "application/xml" || media.endsWith("+xml");
  return { type: isStringLike ? "string" : "object" };
}

/** Synthesize the canonical OpenAPI Discovery stanza for a single GET document. */
function synthesizeOpenApi(
  path: string,
  contentType: string,
  spec: DocumentOpenApiSpec,
): Record<string, object> {
  return {
    [path]: {
      get: {
        operationId: spec.operationId,
        summary: spec.summary,
        description: spec.description,
        tags: spec.tags ?? ["Discovery"],
        responses: {
          "200": {
            description: spec.responseDescription ?? spec.summary,
            content: { [contentType]: { schema: schemaForContentType(contentType) } },
          },
        },
      },
    },
  };
}

/**
 * Build a `SurfaceRegistration` for a single-route document surface. See the
 * module header and spec/SPEC.md → surface_factory.
 */
export function documentSurface(spec: DocumentSurfaceSpec): SurfaceRegistration {
  const cacheControl =
    spec.cacheControl === undefined ? DEFAULT_CACHE_CONTROL : spec.cacheControl;

  const openapi = isOpenApiSpec(spec.openapi)
    ? synthesizeOpenApi(spec.path, spec.contentType, spec.openapi)
    : spec.openapi;

  return {
    metadata: spec.metadata,
    openapi,
    mount(router, { config }) {
      router.get(spec.path, (ctx) => {
        const value = spec.body(config, ctx);
        const out = typeof value === "string" ? value : JSON.stringify(value);
        ctx.setHeader("Content-Type", spec.contentType);
        if (cacheControl !== null) ctx.setHeader("Cache-Control", cacheControl);
        return ctx.text(out);
      });
      spec.extraRoutes?.(router, config);
    },
  };
}
