/**
 * Byte-parity guard for the Category-B batch-2 surfaces migrated onto the
 * shared `documentSurface` factory (debulk_4 #4).
 *
 * Batch 2 targeted 8 candidate modules, but only the genuinely plain-Cat-B
 * shape — a single GET serving a static document body — can be expressed by the
 * factory. The other 7 (reputation, cost_aware, intent_signature,
 * speculative_dry_run, streaming_status, sdk_examples, typed_client_download)
 * carry routes the factory cannot host (POST endpoints, query/param parsing,
 * async DB reads, SSE streaming, auth middleware, per-request Content-Type,
 * ETag/304 conditionals) and were left hand-written. Only
 * `behavioral_profile_risk_posture` migrated.
 *
 * The migration's hard constraint is BYTE-PARITY: the served body, headers, the
 * `pattern_id` in `/api/surfaces`, and the aggregated OpenAPI fragment must be
 * identical before and after. The expected `Content-Type` / `Cache-Control`,
 * the exact served body, and the OpenAPI fragment below were captured from the
 * pre-migration output (the parity oracle). The OpenAPI fixture
 * (`__fixtures__/cat-b-batch2-openapi.json`) is a verbatim snapshot of the
 * pre-migration `/api/openapi.json` paths for this route. A drift here is a
 * regression, not a test to relax.
 */

import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";
import expectedOpenApi from "./__fixtures__/cat-b-batch2-openapi.json" with { type: "json" };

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
  { path: "/api/profiles", contentType: "application/json", cacheControl: null, patternId: "behavioral_profile_risk_posture" },
];

/**
 * The exact pre-migration response body for each migrated route. The factory
 * serializes the body builder's return via `JSON.stringify` (no spacing), which
 * is byte-identical to the prior `c.json(...)` output — pinned here verbatim so
 * any drift in key order, number formatting, or string escaping fails loudly.
 */
const EXACT_BODIES: Record<string, string> = {
  "/api/profiles":
    '{"profiles":[{"id":"conservative","name":"Conservative","description":"Maximum accuracy with frontier models. Higher cost but most reliable results.","preset":"frontier_generalist","confidence_threshold":0.98,"max_cost_usd":2},{"id":"balanced","name":"Balanced","description":"Good balance of cost, speed, and accuracy. Recommended for most use cases.","preset":"generalist","confidence_threshold":0.95,"max_cost_usd":1},{"id":"quick","name":"Quick","description":"Fast and cheap. Good for low-stakes decisions or rapid iteration.","preset":"efficient","confidence_threshold":0.8,"max_cost_usd":0.25}],"usage":"Include \\"profile\\": \\"<profile_id>\\" in your POST /api/poll request body. Profile values override preset, confidence_threshold, and max_cost_usd."}',
};

describe("Cat-B batch 2 — documentSurface byte-parity", () => {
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

  describe("response body", () => {
    for (const r of ROUTES) {
      it(`${r.path} serves the exact pre-migration body bytes`, async () => {
        const res = await app.request(r.path);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(EXACT_BODIES[r.path]);
      });
    }
  });

  describe("/api/surfaces listing", () => {
    it("lists every batch-2 pattern_id (exact, _surface suffix preserved)", async () => {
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
