import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";

/** In-memory idempotency cache. TTL: 24 hours. */
const cache = new Map<string, { status: number; body: string; timestamp: number }>();
const TTL_MS = 24 * 60 * 60 * 1000;

// Evict expired entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.timestamp > TTL_MS) cache.delete(key);
  }
}, 5 * 60 * 1000).unref();

export const idempotencyKeyRetrySafetySurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "idempotency_key_retry_safety_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Idempotency-Key header support to prevent duplicate operations on retry",
    user_story:
      "As an agent retrying a timed-out POST, I include an Idempotency-Key header so the server returns the cached result instead of creating a duplicate poll, because network failures are common and retries must be safe.",
    artifacts: ["Idempotency-Key request header", "Idempotency-Key response header"],
    detection_rule: "POST requests with Idempotency-Key header return cached response on replay",
    standard_refs: ["IETF Idempotency-Key Header"],
  },
  mount(app: Hono) {
    // Apply to mutation endpoints that should be idempotent
    // /api/checkout and /api/deposit moved to the account service
    // (account.eloquentanalytics.com); polls only owns /api/poll and /api/feedback here.
    const idempotentPaths = ["/api/poll", "/api/feedback"];

    app.use("*", async (c, next) => {
      const path = c.req.path;
      const method = c.req.method;

      if (method !== "POST" || !idempotentPaths.includes(path)) {
        return next();
      }

      const idempotencyKey = c.req.header("Idempotency-Key");
      if (!idempotencyKey) {
        return next();
      }

      // Check cache
      const cached = cache.get(idempotencyKey);
      if (cached && Date.now() - cached.timestamp < TTL_MS) {
        return new Response(cached.body, {
          status: cached.status,
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
            "X-Idempotency-Replayed": "true",
          },
        });
      }

      // Execute and cache
      await next();

      // Cache the response
      if (c.res) {
        const cloned = c.res.clone();
        const body = await cloned.text();
        cache.set(idempotencyKey, {
          status: cloned.status,
          body,
          timestamp: Date.now(),
        });
        c.res.headers.set("Idempotency-Key", idempotencyKey);
      }
    });
  },
};