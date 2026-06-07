/**
 * @surface static_anonymous_html
 * @category emerging
 * @artifacts GET / (static), GET /surfaces (static), GET /pricing (static), GET /result/:id (static)
 * @standard_refs RFC 7234, RFC 7232, RFC 7231
 *
 * Reference: eloquentpoll tests/unit/surfaces/static-anonymous-html.test.ts
 * Adapted for eloquentsurfaces: declaration-only surface (no mount), no
 * fetchMock, no LiteLLM env vars.  The eloquentpoll surface is VERY heavy —
 * it imports fetchMock, DB, and renders poll-specific marketing pages.  Here
 * we strip that to the essentials:
 *
 *   1. Helper unit tests: cacheHeaders(), withETag(), TTL constants.
 *   2. Metadata registration: surface appears in /api/surfaces catalog.
 *   3. Coexistence: does not conflict with agent_homepage / human_homepage.
 *
 * Why no HTTP middleware tests?  Hono resolves routes in registration order:
 * a use("*") registered after an existing get("/") terminal never fires for
 * that route.  agent_homepage is a builtin (always mounted first), so
 * injecting caching headers via middleware is not viable without modifying
 * index.ts.  The surface is therefore declaration-only; hosts call
 * cacheHeaders() / withETag() in their own terminal handlers.
 *
 * Registration: manual pattern (resetSurfaces + builtinSurfaces +
 * registerSurface + mountAll) so the surface is added to the catalog.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import {
  staticAnonymousHtmlSurface,
  cacheHeaders,
  withETag,
  SMAXAGE_LANDING,
  SMAXAGE_CATALOG,
  SMAXAGE_STATIC,
  SMAXAGE_RESOURCE,
} from "../../src/surfaces/static_anonymous_html.js";
import { createReferenceBackend } from "../../src/reference/app.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(staticAnonymousHtmlSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

// ---------------------------------------------------------------------------
// Helper unit tests (no HTTP layer needed)
// ---------------------------------------------------------------------------

describe("static_anonymous_html helpers", () => {
  describe("cacheHeaders()", () => {
    it("returns Cache-Control with public and the given s-maxage", () => {
      const h = cacheHeaders(300);
      expect(h["Cache-Control"]).toContain("public");
      expect(h["Cache-Control"]).toContain("s-maxage=300");
    });

    it("includes stale-while-revalidate=60 for grace-period serving", () => {
      const h = cacheHeaders(600);
      expect(h["Cache-Control"]).toContain("stale-while-revalidate=60");
    });

    it("includes Vary: Cookie to split CDN cache by session presence", () => {
      const h = cacheHeaders(300);
      expect(h["Vary"]).toContain("Cookie");
    });

    it("respects arbitrary smaxage values", () => {
      expect(cacheHeaders(SMAXAGE_CATALOG)["Cache-Control"]).toContain(`s-maxage=${SMAXAGE_CATALOG}`);
      expect(cacheHeaders(SMAXAGE_STATIC)["Cache-Control"]).toContain(`s-maxage=${SMAXAGE_STATIC}`);
      expect(cacheHeaders(SMAXAGE_RESOURCE)["Cache-Control"]).toContain(`s-maxage=${SMAXAGE_RESOURCE}`);
    });

    it("returns a plain object (not a Headers instance)", () => {
      const h = cacheHeaders(300);
      expect(typeof h).toBe("object");
      expect(typeof h["Cache-Control"]).toBe("string");
      expect(typeof h["Vary"]).toBe("string");
    });
  });

  describe("withETag()", () => {
    it("adds an ETag key to the header map", () => {
      const result = withETag("hello world", { "Cache-Control": "public" });
      expect(result["ETag"]).toBeDefined();
    });

    it("produces a weak ETag (W/ prefix)", () => {
      const result = withETag("hello world", {});
      expect(result["ETag"]).toMatch(/^W\//);
    });

    it("ETag changes when content changes", () => {
      const a = withETag("page A content", {});
      const b = withETag("page B content", {});
      expect(a["ETag"]).not.toBe(b["ETag"]);
    });

    it("ETag is stable for identical content", () => {
      const a = withETag("stable content", {});
      const b = withETag("stable content", {});
      expect(a["ETag"]).toBe(b["ETag"]);
    });

    it("preserves all existing headers alongside ETag", () => {
      const result = withETag("body", {
        "Cache-Control": "public, s-maxage=300",
        "Vary": "Cookie",
        "X-Custom": "value",
      });
      expect(result["Cache-Control"]).toContain("s-maxage=300");
      expect(result["Vary"]).toContain("Cookie");
      expect(result["X-Custom"]).toBe("value");
      expect(result["ETag"]).toBeDefined();
    });

    it("does not mutate the input headers object", () => {
      const input: Record<string, string> = { "Cache-Control": "public" };
      withETag("content", input);
      expect("ETag" in input).toBe(false);
    });
  });

  describe("TTL constants", () => {
    it("SMAXAGE_LANDING is 300 seconds (5 min)", () => {
      expect(SMAXAGE_LANDING).toBe(300);
      expect(Number.isInteger(SMAXAGE_LANDING)).toBe(true);
    });

    it("SMAXAGE_CATALOG >= SMAXAGE_LANDING", () => {
      expect(SMAXAGE_CATALOG).toBeGreaterThanOrEqual(SMAXAGE_LANDING);
    });

    it("SMAXAGE_STATIC >= SMAXAGE_CATALOG (pricing caches longest)", () => {
      expect(SMAXAGE_STATIC).toBeGreaterThanOrEqual(SMAXAGE_CATALOG);
      expect(SMAXAGE_STATIC).toBe(3600);
    });

    it("SMAXAGE_RESOURCE <= SMAXAGE_LANDING (per-resource pages expire quickly)", () => {
      expect(SMAXAGE_RESOURCE).toBeLessThanOrEqual(SMAXAGE_LANDING);
      expect(SMAXAGE_RESOURCE).toBe(60);
    });

    it("all TTL constants are positive integers", () => {
      for (const c of [SMAXAGE_LANDING, SMAXAGE_CATALOG, SMAXAGE_STATIC, SMAXAGE_RESOURCE]) {
        expect(Number.isInteger(c)).toBe(true);
        expect(c).toBeGreaterThan(0);
      }
    });
  });

  describe("cacheHeaders() + withETag() composed", () => {
    it("composing both helpers produces Cache-Control, Vary, and ETag", () => {
      const result = withETag("some page html", cacheHeaders(SMAXAGE_LANDING));
      expect(result["Cache-Control"]).toContain("public");
      expect(result["Cache-Control"]).toContain(`s-maxage=${SMAXAGE_LANDING}`);
      expect(result["Vary"]).toContain("Cookie");
      expect(result["ETag"]).toMatch(/^W\//);
    });

    it("composing with SMAXAGE_STATIC produces s-maxage=3600", () => {
      const result = withETag("pricing page", cacheHeaders(SMAXAGE_STATIC));
      expect(result["Cache-Control"]).toContain("s-maxage=3600");
    });
  });
});

// ---------------------------------------------------------------------------
// Metadata / registration tests
// ---------------------------------------------------------------------------

describe("static_anonymous_html metadata", () => {
  it("surface is registered in the /api/surfaces catalog", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json() as Array<{ pattern_id: string }>;
    const ids = body.map((s) => s.pattern_id);
    expect(ids).toContain("static_anonymous_html");
  });

  it("surface has category: emerging", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{ pattern_id: string; category: string }>;
    const surface = body.find((s) => s.pattern_id === "static_anonymous_html");
    expect(surface).toBeDefined();
    expect(surface!.category).toBe("emerging");
  });

  it("surface user_types includes both human and coding_agent", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{ pattern_id: string; user_types: string[] }>;
    const surface = body.find((s) => s.pattern_id === "static_anonymous_html");
    expect(surface!.user_types).toContain("human");
    expect(surface!.user_types).toContain("coding_agent");
  });

  it("surface artifacts include the four expected static routes", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{ pattern_id: string; artifacts: string[] }>;
    const surface = body.find((s) => s.pattern_id === "static_anonymous_html");
    expect(surface!.artifacts).toContain("GET / (static)");
    expect(surface!.artifacts).toContain("GET /surfaces (static)");
    expect(surface!.artifacts).toContain("GET /pricing (static)");
    expect(surface!.artifacts).toContain("GET /result/:id (static)");
  });

  it("surface has non-empty description and user_story", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{
      pattern_id: string;
      description: string;
      user_story: string;
    }>;
    const surface = body.find((s) => s.pattern_id === "static_anonymous_html");
    expect(surface!.description.length).toBeGreaterThan(0);
    expect(surface!.user_story.length).toBeGreaterThan(0);
  });

  it("surface standard_refs include RFC 7234, RFC 7232, and RFC 7231", () => {
    const { metadata } = staticAnonymousHtmlSurface;
    expect(metadata.standard_refs).toBeDefined();
    expect(metadata.standard_refs).toContain("RFC 7234");
    expect(metadata.standard_refs).toContain("RFC 7232");
    expect(metadata.standard_refs).toContain("RFC 7231");
  });

  it("surface is declaration-only (no mount function)", () => {
    expect(staticAnonymousHtmlSurface.mount).toBeUndefined();
  });

  it("does not conflict with agent_homepage (both coexist in catalog)", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{ pattern_id: string }>;
    const ids = body.map((s) => s.pattern_id);
    expect(ids).toContain("agent_homepage");
    expect(ids).toContain("static_anonymous_html");
  });

  it("does not conflict with human_homepage (both coexist in catalog)", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    const body = await res.json() as Array<{ pattern_id: string }>;
    const ids = body.map((s) => s.pattern_id);
    expect(ids).toContain("human_homepage");
    expect(ids).toContain("static_anonymous_html");
  });

  it("GET / still returns 200 HTML (agent_homepage not displaced by registration)", async () => {
    const app = makeApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
  });
});
