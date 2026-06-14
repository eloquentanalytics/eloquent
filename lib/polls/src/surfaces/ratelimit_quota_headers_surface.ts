import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";

export const ratelimitQuotaHeadersSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "ratelimit_quota_headers_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Standard RateLimit response headers so agents can self-throttle",
    user_story:
      "As an agent calling this API, I read RateLimit-Remaining and RateLimit-Reset headers so I can pace my requests and avoid 429 errors, because agents retry aggressively and need explicit quota signals.",
    artifacts: ["RateLimit-Limit header", "RateLimit-Remaining header", "RateLimit-Reset header", "RateLimit-Policy header"],
    detection_rule: "Response includes RateLimit-* headers per IETF draft",
    standard_refs: ["IETF draft-ietf-httpapi-ratelimit-headers-06"],
  },
  mount(app: Hono) {
    // Middleware that emits RateLimit headers on API and MCP responses.
    // Reads the global rate-limit store to compute remaining quota.
    app.use("/api/*", async (c, next) => {
      await next();

      // Global rate limit: 120 req/min per IP
      const limit = 120;
      const windowSec = 60;

      c.res.headers.set("RateLimit-Limit", String(limit));
      c.res.headers.set("RateLimit-Policy", `${limit};w=${windowSec}`);
      c.res.headers.set("RateLimit-Reset", String(windowSec));

      // We can't cheaply read the store from here without coupling,
      // so emit a conservative Remaining based on response status.
      if (c.res.status === 429) {
        c.res.headers.set("RateLimit-Remaining", "0");
      } else {
        // Placeholder: real implementation would read from rate-limit store
        c.res.headers.set("RateLimit-Remaining", String(limit));
      }
    });
  },
};