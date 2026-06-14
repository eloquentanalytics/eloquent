/**
 * documentSurface — the Category-B surface factory.
 *
 * These tests prove that a surface built by `documentSurface` is
 * indistinguishable from a hand-written "document" twin: same OpenAPI
 * Discovery stanza, same Content-Type, same default Cache-Control, same served
 * body, and that `body(cfg, ctx)` receives the live MountContext config + the
 * request context. `api_catalog` is the parity oracle — the factory twin is
 * asserted byte-for-byte against the shipped hand-written surface.
 *
 * See spec/SPEC.md → domain_model → surface_factory.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { createSurfacesBackend } from "../../src/backend.js";
import { documentSurface } from "../../src/surfaces/factory.js";
import { apiCatalogSurface } from "../../src/surfaces/api_catalog.js";
import type {
  Principal,
  RequestContext,
  SurfaceMetadata,
  SurfacesConfig,
  SurfaceRegistration,
} from "../../src/types.js";

const CONFIG: SurfacesConfig = {
  serviceName: "Test Service",
  baseUrl: "http://test.local",
  contact: "ops@test.local",
};

/** Mount a single surface in isolation and return the Hono app for app.request(). */
function mountOne(surface: SurfaceRegistration): Hono {
  resetSurfaces();
  registerSurface(surface);
  const app = new Hono();
  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: CONFIG,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

// ---------------------------------------------------------------------------
// Parity oracle: a documentSurface twin of the shipped api_catalog surface.
// Same metadata, same body data, same content-type, same openapi strings —
// expressed through the factory instead of a hand-written mount().
// ---------------------------------------------------------------------------

const apiCatalogMetadata: SurfaceMetadata = {
  pattern_id: "api_catalog",
  category: "emerging",
  user_types: ["coding_agent"],
  description: "RFC 9727 API catalog for automated API discovery via linkset format",
  user_story:
    "As an agent performing API discovery, I fetch /.well-known/api-catalog to find service-desc, service-doc, and status links in a machine-readable format, because RFC 9727 linksets are the standard way to advertise API metadata.",
  artifacts: ["GET /.well-known/api-catalog"],
  detection_rule: "GET request to /.well-known/api-catalog",
  standard_refs: ["RFC 9727", "RFC 9264"],
};

function buildApiCatalogTwin(): SurfaceRegistration {
  return documentSurface({
    metadata: apiCatalogMetadata,
    path: "/.well-known/api-catalog",
    contentType: "application/linkset+json",
    openapi: {
      operationId: "getApiCatalog",
      summary: "API catalog (RFC 9727)",
      description: "RFC 9727 API catalog in linkset+json format.",
      responseDescription: "API catalog linkset",
    },
    // Returns a plain object; the factory JSON.stringify's it — byte-identical
    // to the hand-written twin's `ctx.text(JSON.stringify(catalog))`.
    body: (cfg) => {
      const base = cfg.baseUrl.replace(/\/$/, "");
      return {
        linkset: [
          {
            anchor: `${base}/api`,
            links: [
              { rel: "service-doc", href: `${base}/llms.txt`, type: "text/plain" },
              { rel: "status", href: `${base}/api/surfaces`, type: "application/json" },
            ],
          },
          {
            anchor: `${base}/api/mcp`,
            links: [
              { rel: "service-desc", href: `${base}/.well-known/mcp/server-card.json`, type: "application/json" },
            ],
          },
        ],
      };
    },
  });
}

describe("documentSurface", () => {
  describe("parity with the hand-written api_catalog twin", () => {
    it("produces an identical openapi stanza", () => {
      const twin = buildApiCatalogTwin();
      expect(twin.openapi).toEqual(apiCatalogSurface.openapi);
    });

    it("passes metadata through verbatim (no pattern_id / metadata rewriting)", () => {
      const twin = buildApiCatalogTwin();
      // Same object reference — the factory never copies/rewrites metadata.
      expect(twin.metadata).toBe(apiCatalogMetadata);
      expect(twin.metadata).toEqual(apiCatalogSurface.metadata);
    });

    it("serves a byte-identical body with identical headers", async () => {
      const twinApp = mountOne(buildApiCatalogTwin());
      const oracleApp = mountOne(apiCatalogSurface);

      const twinRes = await twinApp.request("/.well-known/api-catalog");
      const oracleRes = await oracleApp.request("/.well-known/api-catalog");

      expect(twinRes.status).toBe(200);
      expect(oracleRes.status).toBe(200);

      expect(twinRes.headers.get("content-type")).toBe(
        oracleRes.headers.get("content-type"),
      );
      expect(twinRes.headers.get("cache-control")).toBe(
        oracleRes.headers.get("cache-control"),
      );

      const twinBody = await twinRes.text();
      const oracleBody = await oracleRes.text();
      expect(twinBody).toBe(oracleBody);
    });
  });

  describe("synthesized response headers", () => {
    it("stamps the declared Content-Type", async () => {
      const app = mountOne(buildApiCatalogTwin());
      const res = await app.request("/.well-known/api-catalog");
      expect(res.headers.get("content-type")).toBe("application/linkset+json");
    });

    it("defaults Cache-Control to public, max-age=86400", async () => {
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_default_cache" },
          path: "/doc-default-cache",
          contentType: "text/plain; charset=utf-8",
          openapi: { operationId: "getX", summary: "X", description: "X." },
          body: () => "hello",
        }),
      );
      const res = await app.request("/doc-default-cache");
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    });

    it("honors an explicit Cache-Control override", async () => {
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_custom_cache" },
          path: "/doc-custom-cache",
          contentType: "text/plain; charset=utf-8",
          cacheControl: "public, max-age=60",
          openapi: { operationId: "getX", summary: "X", description: "X." },
          body: () => "hello",
        }),
      );
      const res = await app.request("/doc-custom-cache");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    });

    it("omits Cache-Control when set to null", async () => {
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_no_cache" },
          path: "/doc-no-cache",
          contentType: "text/plain; charset=utf-8",
          cacheControl: null,
          openapi: { operationId: "getX", summary: "X", description: "X." },
          body: () => "hello",
        }),
      );
      const res = await app.request("/doc-no-cache");
      expect(res.headers.get("cache-control")).toBeNull();
    });
  });

  describe("body serialization", () => {
    it("serves a string body verbatim", async () => {
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_string_body" },
          path: "/doc-string",
          contentType: "text/plain; charset=utf-8",
          openapi: { operationId: "getStr", summary: "Str", description: "Str." },
          body: () => "raw text body",
        }),
      );
      const res = await app.request("/doc-string");
      expect(await res.text()).toBe("raw text body");
    });

    it("JSON.stringify's a non-string body", async () => {
      const value = { a: 1, b: [2, 3], c: "four" };
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_object_body" },
          path: "/doc-object",
          contentType: "application/json",
          openapi: { operationId: "getObj", summary: "Obj", description: "Obj." },
          body: () => value,
        }),
      );
      const res = await app.request("/doc-object");
      expect(await res.text()).toBe(JSON.stringify(value));
    });
  });

  describe("body(cfg, ctx) context contract", () => {
    it("receives the MountContext config and the live request context", async () => {
      let seenBaseUrl: string | undefined;
      let seenServiceName: string | undefined;
      let seenPath: string | undefined;
      let seenQuery: string | undefined;

      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_ctx_probe" },
          path: "/doc-ctx",
          contentType: "application/json",
          openapi: { operationId: "getCtx", summary: "Ctx", description: "Ctx." },
          body: (cfg: SurfacesConfig, ctx: RequestContext) => {
            seenBaseUrl = cfg.baseUrl;
            seenServiceName = cfg.serviceName;
            seenPath = ctx.path;
            seenQuery = ctx.query("q");
            return { ok: true };
          },
        }),
      );

      const res = await app.request("/doc-ctx?q=hello");
      expect(res.status).toBe(200);
      expect(seenBaseUrl).toBe("http://test.local");
      expect(seenServiceName).toBe("Test Service");
      expect(seenPath).toBe("/doc-ctx");
      expect(seenQuery).toBe("hello");
    });
  });

  describe("openapi stanza synthesis", () => {
    it("synthesizes a Discovery stanza with object schema for JSON content-types", () => {
      const surface = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_synth_json" },
        path: "/synth-json",
        contentType: "application/json",
        openapi: {
          operationId: "getSynthJson",
          summary: "Synth JSON",
          description: "A synthesized JSON document.",
          responseDescription: "JSON document",
        },
        body: () => ({}),
      });
      expect(surface.openapi).toEqual({
        "/synth-json": {
          get: {
            operationId: "getSynthJson",
            summary: "Synth JSON",
            description: "A synthesized JSON document.",
            tags: ["Discovery"],
            responses: {
              "200": {
                description: "JSON document",
                content: { "application/json": { schema: { type: "object" } } },
              },
            },
          },
        },
      });
    });

    it("uses a string schema for text/xml content-types", () => {
      const surfaceText = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_synth_text" },
        path: "/synth.txt",
        contentType: "text/plain; charset=utf-8",
        openapi: { operationId: "getTxt", summary: "Txt", description: "Txt." },
        body: () => "x",
      });
      const op = (surfaceText.openapi as Record<string, { get: { responses: { "200": { content: Record<string, { schema: object }> } } } }>)[
        "/synth.txt"
      ];
      expect(op.get.responses["200"].content["text/plain; charset=utf-8"].schema).toEqual({
        type: "string",
      });

      const surfaceXml = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_synth_xml" },
        path: "/synth.xml",
        contentType: "application/xml; charset=utf-8",
        openapi: { operationId: "getXml", summary: "Xml", description: "Xml." },
        body: () => "<x/>",
      });
      const opXml = (surfaceXml.openapi as Record<string, { get: { responses: { "200": { content: Record<string, { schema: object }> } } } }>)[
        "/synth.xml"
      ];
      expect(opXml.get.responses["200"].content["application/xml; charset=utf-8"].schema).toEqual(
        { type: "string" },
      );
    });

    it("defaults tags to [Discovery] and the 200 description to the summary", () => {
      const surface = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_synth_defaults" },
        path: "/synth-defaults",
        contentType: "application/json",
        openapi: {
          operationId: "getDefaults",
          summary: "Default summary",
          description: "Default description.",
        },
        body: () => ({}),
      });
      const op = (surface.openapi as Record<string, { get: { tags: string[]; responses: { "200": { description: string } } } }>)[
        "/synth-defaults"
      ];
      expect(op.get.tags).toEqual(["Discovery"]);
      expect(op.get.responses["200"].description).toBe("Default summary");
    });

    it("honors a custom tags array", () => {
      const surface = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_synth_tags" },
        path: "/synth-tags",
        contentType: "application/json",
        openapi: {
          operationId: "getTags",
          summary: "Tags",
          description: "Tags.",
          tags: ["Agent Discovery"],
        },
        body: () => ({}),
      });
      const op = (surface.openapi as Record<string, { get: { tags: string[] } }>)["/synth-tags"];
      expect(op.get.tags).toEqual(["Agent Discovery"]);
    });

    it("passes a ready openapi paths map through unchanged", () => {
      const ready = {
        "/ready": {
          get: {
            operationId: "getReady",
            summary: "Ready",
            description: "Pre-built stanza.",
            tags: ["Custom"],
            responses: { "200": { description: "OK" } },
          },
        },
      };
      const surface = documentSurface({
        metadata: { ...apiCatalogMetadata, pattern_id: "doc_ready_openapi" },
        path: "/ready",
        contentType: "application/json",
        openapi: ready,
        body: () => ({}),
      });
      expect(surface.openapi).toEqual(ready);
    });
  });

  describe("extraRoutes escape hatch", () => {
    it("mounts a second route alongside the templated GET", async () => {
      const app = mountOne(
        documentSurface({
          metadata: { ...apiCatalogMetadata, pattern_id: "doc_extra_routes" },
          path: "/primary",
          contentType: "application/json",
          openapi: { operationId: "getPrimary", summary: "Primary", description: "Primary." },
          body: () => ({ route: "primary" }),
          extraRoutes: (router, cfg) => {
            router.get("/secondary", (ctx) =>
              ctx.json({ route: "secondary", base: cfg.baseUrl }),
            );
          },
        }),
      );

      const primary = await app.request("/primary");
      expect(primary.status).toBe(200);
      expect(await primary.json()).toEqual({ route: "primary" });

      const secondary = await app.request("/secondary");
      expect(secondary.status).toBe(200);
      expect(await secondary.json()).toEqual({
        route: "secondary",
        base: "http://test.local",
      });
    });
  });
});
