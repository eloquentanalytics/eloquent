import type { MiddlewareHandler } from "hono";
import { getAuth } from "eloquentsurfaces/auth";
import { errorEnvelope } from "./server.js";

interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  eloquentApiKey?: string;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export function rateLimiter(opts: RateLimitOptions = {}): MiddlewareHandler {
  const windowMs = opts.windowMs ?? 60_000;
  const max = opts.max ?? 60;
  const eloquentApiKey = opts.eloquentApiKey;

  const hits = new Map<string, RateLimitEntry>();

  // Periodic cleanup of expired entries
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now >= entry.resetAt) {
        hits.delete(key);
      }
    }
  }, windowMs);
  cleanup.unref();

  return async (c, next) => {
    // Bypass rate limiting for authorized requests (master or issued key):
    // any request the shared auth middleware resolved into eqAuth.
    if (getAuth(c) != null) {
      return next();
    }

    // Fallback: direct master-key check (backward compat)
    if (eloquentApiKey) {
      const authHeader = c.req.header("authorization");
      if (authHeader) {
        const token = authHeader.replace(/^Bearer\s+/i, "");
        if (token === eloquentApiKey) {
          return next();
        }
      }
    }

    const ip =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
      c.req.header("x-real-ip") ??
      "unknown";

    const now = Date.now();
    let entry = hits.get(ip);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }

    entry.count++;

    if (entry.count > max) {
      return c.json(
        errorEnvelope(
          "Rate limit exceeded. Please try again later.",
          "rate_limit_error",
        ),
        429,
      );
    }

    return next();
  };
}
