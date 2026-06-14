/**
 * Byte-parity guard for the Category-B batch-1 surfaces migrated onto the
 * shared `documentSurface` factory (debulk_4 #3).
 *
 * These 8 modules were rewritten to source their metadata + OpenAPI + single
 * document-GET shape from `documentSurface` instead of hand-rolling the
 * registration and header ceremony. The migration's hard constraint is
 * BYTE-PARITY: the served headers, the `pattern_id` in `/api/surfaces`, and the
 * aggregated OpenAPI fragment must be identical before and after.
 *
 * The expected `Content-Type` / `Cache-Control` values and the OpenAPI
 * fragments below were captured from the pre-migration output (the parity
 * oracle). The OpenAPI fixture (`__fixtures__/cat-b-batch1-openapi.json`) is a
 * verbatim snapshot of the pre-migration `/api/openapi.json` paths for these
 * routes. A drift here is a regression, not a test to relax.
 *
 * The per-module body assertions live in each module's own test
 * (`robots-txt-surface.test.ts`, etc.); this file pins the cross-cutting
 * header / catalog / OpenAPI contract the factory now produces.
 */

import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";
import expectedOpenApi from "./__fixtures__/cat-b-batch1-openapi.json" with { type: "json" };

/**
 * Each migrated route with the exact response headers it must serve and the
 * `pattern_id` that must list it in `/api/surfaces`. `cacheControl: null` means
 * the route serves NO `Cache-Control` header (the `c.json` modules) — that
 * absence is part of the contract.
 */
const ROUTES: Array<{
  path: string;
  contentType: string;
  cacheControl: string | null;
  patternId: string;
}> = [
  { path: "/robots.txt", contentType: "text/plain; charset=UTF-8", cacheControl: "public, max-age=86400", patternId: "robots_txt_surface" },
  { path: "/sitemap.xml", contentType: "application/xml; charset=utf-8", cacheControl: "public, max-age=86400", patternId: "sitemap_xml_surface" },
  { path: "/.well-known/api-catalog", contentType: "application/linkset+json", cacheControl: "public, max-age=86400", patternId: "api_catalog_surface" },
  { path: "/.well-known/mcp/server-card.json", contentType: "application/json", cacheControl: "public, max-age=86400", patternId: "mcp_server_card_surface" },
  { path: "/.well-known/agent-skills/index.json", contentType: "application/json", cacheControl: "public, max-age=86400", patternId: "agent_skills_index_surface" },
  { path: "/api/routing-descriptions.json", contentType: "application/json", cacheControl: null, patternId: "schema_first_routing_descriptions" },
  { path: "/.well-known/ai-plugin.json", contentType: "application/json", cacheControl: null, patternId: "discovery_metadata_cards" },
  { path: "/api/agent-card", contentType: "application/json", cacheControl: null, patternId: "discovery_metadata_cards" },
  { path: "/api/errors/catalog", contentType: "application/json", cacheControl: null, patternId: "machine_readable_recovery_guidance" },
];

describe("Cat-B batch 1 — documentSurface byte-parity", () => {
  describe("response headers", () => {
    for (const r of ROUTES) {
      it(`${r.path} serves the exact Content-Type and Cache-Control`, async () => {
        const res = await app.request(r.path);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe(r.contentType);
        expect(res.headers.get("cache-control")).toBe(r.cacheControl);
      });
    }
  });

  describe("/api/surfaces listing", () => {
    it("lists every batch-1 pattern_id (exact, _surface suffix preserved)", async () => {
      const res = await app.request("/api/surfaces");
      expect(res.status).toBe(200);
      const surfaces = (await res.json()) as Array<{ pattern_id: string }>;
      const ids = new Set(surfaces.map((s) => s.pattern_id));
      for (const patternId of new Set(ROUTES.map((r) => r.patternId))) {
        expect(ids.has(patternId)).toBe(true);
      }
    });
  });

  describe("aggregated OpenAPI fragment", () => {
    it("matches the pre-migration snapshot exactly for every route", async () => {
      const res = await app.request("/api/openapi.json");
      expect(res.status).toBe(200);
      const doc = (await res.json()) as { paths: Record<string, unknown> };
      for (const [path, fragment] of Object.entries(expectedOpenApi)) {
        expect(doc.paths[path]).toEqual(fragment);
      }
    });
  });
});
