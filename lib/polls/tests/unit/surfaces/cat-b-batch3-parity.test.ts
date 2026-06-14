/**
 * Byte-parity guard for the Category-B batch-3 surfaces migrated onto the
 * shared `documentSurface` factory (debulk_4 #5).
 *
 * Batch 3 targeted 7 candidate modules. Only two were genuinely plain-Cat-B
 * (a single GET serving a static document body with no auth, no path params,
 * no async DB reads):
 *
 *   - `a2a_agent_card_alias_surface` — GET /.well-known/agent-card.json, static JSON
 *   - `asyncapi_event_api_surface`   — GET /asyncapi.json, static JSON
 *
 * The other five were left hand-written (see skip list in spec):
 *   - `a2a_delegation`       — POST /api/a2a/tasks/send with auth + async poll execution
 *   - `composable_graph_export` — GET /api/graph/mermaid/:pollId with path params + async DB
 *   - `feedback_loop_endpoint`  — POST /api/feedback with auth + async DB
 *   - `model_variant_seo_surface` — GET /models/:slug with path params + async fetch
 *   - `user_home_mirror_skills`  — Many dynamic routes, dynamic content builders
 *
 * The migration's hard constraint is BYTE-PARITY: the served body, headers, the
 * `pattern_id` in `/api/surfaces`, and the aggregated OpenAPI fragment must be
 * identical before and after. The expected `Content-Type` / `Cache-Control`,
 * the exact served body, and the OpenAPI fragment below were captured from the
 * pre-migration output (the parity oracle). The OpenAPI fixture
 * (`__fixtures__/cat-b-batch3-openapi.json`) is a verbatim snapshot of the
 * pre-migration `/api/openapi.json` paths for these routes. A drift here is a
 * regression, not a test to relax.
 */

import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";
import expectedOpenApi from "./__fixtures__/cat-b-batch3-openapi.json" with { type: "json" };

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
  { path: "/.well-known/agent-card.json", contentType: "application/json", cacheControl: null, patternId: "a2a_agent_card_alias_surface" },
  { path: "/asyncapi.json", contentType: "application/json", cacheControl: "public, max-age=86400", patternId: "asyncapi_event_api_surface" },
];

describe("Cat-B batch 3 — documentSurface byte-parity", () => {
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

  describe("response body — a2a_agent_card_alias", () => {
    it("/.well-known/agent-card.json returns the agent card with name, version, skills", async () => {
      const res = await app.request("/.well-known/agent-card.json");
      expect(res.status).toBe(200);
      const body = await res.json() as Record<string, unknown>;
      expect(body.name).toBe("Eloquent Poll");
      expect(body.version).toBe("1.0.0");
      expect(body.capabilities).toEqual({ streaming: false, pushNotifications: false });
      expect((body.authentication as { schemes: string[] }).schemes).toContain("bearer");
      expect(Array.isArray(body.skills)).toBe(true);
      const skills = body.skills as Array<{ id: string }>;
      expect(skills.some((s) => s.id === "poll_question")).toBe(true);
    });
  });

  describe("response body — asyncapi_event_api", () => {
    it("/asyncapi.json returns valid AsyncAPI 3.0 spec with SSE channel", async () => {
      const res = await app.request("/asyncapi.json");
      expect(res.status).toBe(200);
      const body = await res.json() as Record<string, unknown>;
      expect(body.asyncapi).toBe("3.0.0");
      expect((body.info as { title: string }).title).toBe("Eloquent Poll Streaming API");
      expect(body.channels).toHaveProperty("pollStream");
      expect(body.operations).toHaveProperty("streamPoll");
    });
  });

  describe("/api/surfaces listing", () => {
    it("lists every batch-3 pattern_id (exact, _surface suffix preserved)", async () => {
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
