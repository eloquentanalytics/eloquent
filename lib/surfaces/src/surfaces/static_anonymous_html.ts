/**
 * static_anonymous_html
 *
 * Pattern: server-rendered, publicly cacheable HTML pages served to anonymous
 * visitors (humans and crawling agents) with no client-side data fetching
 * required. The server pre-bakes dynamic data — surface counts, model totals,
 * pricing figures — into the response body at render time so the page is
 * fully meaningful to bots, crawlers, and LLM scrapers without JavaScript.
 *
 * Standards implemented:
 *   - RFC 7234  — HTTP/1.1 Caching (Cache-Control, Vary, ETag)
 *   - RFC 7232  — Conditional Requests (ETag / If-None-Match)
 *   - RFC 7231  — HTTP/1.1 Semantics (Vary: Cookie for personalisation split)
 *
 * Relationship to other surfaces:
 *   - agent_homepage / human_homepage handle the GET / route and own the HTML
 *     rendering for the root path.  This surface does NOT re-register those
 *     routes — Hono's route-match-on-registration order prevents a later
 *     use("*") from intercepting an already-registered terminal route.
 *   - link_headers stamps RFC 8288 Link headers on GET / HTML responses.
 *   - This surface is DECLARATION-ONLY (no mount).  Its purpose is to:
 *       a) register the pattern in the surface catalog so agents see it, and
 *       b) export reusable caching primitives that host apps wire into their
 *          own terminal route handlers (see cacheHeaders, withETag, SMAXAGE_*).
 *
 * Caching strategy (mirrors eloquentpoll reference implementation):
 *   - Generic HTML pages:  s-maxage=300,  stale-while-revalidate=60
 *   - Catalog / index:     s-maxage=600,  stale-while-revalidate=60
 *   - Near-static pages:   s-maxage=3600, stale-while-revalidate=60
 *   - Per-resource pages:  s-maxage=60,   stale-while-revalidate=60
 *   - Cache-Control: public  (safe: all routes here are anonymous)
 *   - Vary: Cookie           (CDN splits cache by session presence)
 *   - ETag: W/"<md5-prefix>" (weak; lets clients skip unchanged payloads)
 *
 * Host adoption pattern:
 *
 *   import { cacheHeaders, withETag, SMAXAGE_LANDING } from "./static_anonymous_html.js";
 *
 *   router.get("/", async (ctx) => {
 *     const html = renderLanding(await getStats());
 *     return ctx.html(html, 200, withETag(html, cacheHeaders(SMAXAGE_LANDING)));
 *   });
 */

import { createHash } from "crypto";
import type { SurfaceRegistration } from "../types.js";

// ---------------------------------------------------------------------------
// Exported helpers (tested directly, reusable by any host that renders HTML
// and wants to adopt the same caching convention as the reference app).
// ---------------------------------------------------------------------------

/**
 * Build a Cache-Control / Vary header pair for publicly cacheable HTML.
 *
 * @param smaxage  Shared-cache TTL in seconds (CDN / reverse-proxy layer).
 *                 Use a lower value (e.g. 60) for frequently-changing pages and
 *                 a higher value (e.g. 3600) for near-static pages like pricing.
 */
export function cacheHeaders(smaxage: number): Record<string, string> {
  return {
    "Cache-Control": `public, s-maxage=${smaxage}, stale-while-revalidate=60`,
    Vary: "Cookie",
  };
}

/**
 * Derive a weak ETag from the response body and merge it into an existing
 * header map.  The hash is a 16-char MD5 hex prefix — cheap and collision-
 * resistant enough for cache-validation (not a security primitive).
 *
 * @param body     The full HTML string that will be sent as the response body.
 * @param headers  Existing header map (e.g. the result of cacheHeaders()).
 *                 Returned unchanged except for the added ETag key.
 */
export function withETag(body: string, headers: Record<string, string>): Record<string, string> {
  const hash = createHash("md5").update(body).digest("hex").slice(0, 16);
  return { ...headers, ETag: `W/"${hash}"` };
}

// ---------------------------------------------------------------------------
// Default smaxage values (exported so host apps can stay consistent).
// ---------------------------------------------------------------------------

/** TTL for the root landing page and other lightly-dynamic pages (5 min). */
export const SMAXAGE_LANDING = 300;

/** TTL for catalog / surfaces index pages (10 min). */
export const SMAXAGE_CATALOG = 600;

/** TTL for near-static pages such as pricing (1 hr). */
export const SMAXAGE_STATIC = 3600;

/** TTL for per-resource pages such as poll results (1 min). */
export const SMAXAGE_RESOURCE = 60;

// ---------------------------------------------------------------------------
// Surface registration (declaration-only — no mount)
// ---------------------------------------------------------------------------

/**
 * `static_anonymous_html` — declaration-only surface (no mount).
 *
 * Registers the pattern in the surface catalog so agents and crawlers that
 * inspect /api/surfaces understand this service serves pre-rendered, CDN-
 * cacheable HTML.  Hosts wire caching into their terminal route handlers by
 * calling cacheHeaders() / withETag() directly (see module comment above).
 *
 * Why no mount?  Hono's router matches on registration order — a use("*")
 * registered after an existing get("/") terminal will never fire for that
 * route.  Since agent_homepage is a builtin surface (always mounted before
 * host surfaces), injecting caching headers via middleware is not reliable.
 * The clean composition point is the terminal handler itself.
 */
export const staticAnonymousHtmlSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "static_anonymous_html",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description:
      "Server-rendered anonymous HTML pages with baked-in data and HTTP caching headers (Cache-Control, Vary, ETag)",
    user_story:
      "As an anonymous visitor or crawling agent, I GET / or any public HTML page and receive fully-rendered markup with real data baked in — no client-side fetch needed — and the response carries Cache-Control / ETag headers so CDNs and HTTP clients cache it efficiently.",
    artifacts: [
      "GET / (static)",
      "GET /surfaces (static)",
      "GET /pricing (static)",
      "GET /result/:id (static)",
    ],
    detection_rule:
      "Anonymous GET to any public HTML route where the response carries Cache-Control: public and an ETag header",
    standard_refs: ["RFC 7234", "RFC 7232", "RFC 7231"],
  },
  // Declaration-only: no mount(). Hosts apply caching at the terminal handler
  // level using the exported cacheHeaders() / withETag() helpers.
};
