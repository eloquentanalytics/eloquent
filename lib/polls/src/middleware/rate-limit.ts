import type { MiddlewareHandler } from "hono";

// WARNING: In-memory rate limiting is per-process only.
// In multi-instance deployments, attackers get N× the rate limit.
// TODO: Replace with Redis-backed rate limiting for production.
if (process.env.NODE_ENV !== "development") {
  console.warn("[SECURITY] Rate limiting uses in-memory storage. Deploy Redis-backed rate limiting for multi-instance production.");
}

interface RateLimitEntry {
  timestamps: number[];
}

const stores = new Map<string, Map<string, RateLimitEntry>>();

// Clean expired entries every 60s
setInterval(() => {
  const now = Date.now();
  for (const store of stores.values()) {
    for (const [key, entry] of store) {
      entry.timestamps = entry.timestamps.filter((t) => now - t < 120_000);
      if (entry.timestamps.length === 0) store.delete(key);
    }
  }
}, 60_000).unref();

export function createRateLimiter(
  name: string,
  windowMs: number,
  maxRequests: number,
  keyFn: (c: { req: { header: (name: string) => string | undefined }; get: (key: string) => string | undefined }) => string,
): MiddlewareHandler {
  const store = new Map<string, RateLimitEntry>();
  stores.set(name, store);

  return async (c, next) => {
    const key = keyFn(c as never);
    if (!key) {
      await next();
      return;
    }

    const now = Date.now();
    const entry = store.get(key) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);

    if (entry.timestamps.length >= maxRequests) {
      return c.json({ error: "Too many requests" }, 429);
    }

    entry.timestamps.push(now);
    store.set(key, entry);
    await next();
  };
}

export function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown";
}

// Global: 120 req/min per IP
export const globalRateLimit = createRateLimiter("global", 60_000, 120, (c) => getClientIp(c));

// Auth login: 10 req/min per IP
export const authRateLimit = createRateLimiter("auth", 60_000, 10, (c) => getClientIp(c));

// Poll: 5 req/min per user
export const pollRateLimit = createRateLimiter("poll", 60_000, 5, (c) => c.get("userId") || getClientIp(c));

// Webhook: 100 req/min per IP
export const webhookRateLimit = createRateLimiter("webhook", 60_000, 100, (c) => getClientIp(c));

// MCP: 10 req/min per IP
export const mcpRateLimit = createRateLimiter("mcp", 60_000, 10, (c) => getClientIp(c));

// Wallet (SIWE): 10 req/min per IP
export const walletRateLimit = createRateLimiter("wallet", 60_000, 10, (c) => getClientIp(c));

// Deposit (x402): 5 req/min per IP
export const depositRateLimit = createRateLimiter("deposit", 60_000, 5, (c) => getClientIp(c));

// API Keys CRUD: 20 req/min per user
export const keysRateLimit = createRateLimiter("keys", 60_000, 20, (c) => c.get("userId") || getClientIp(c));
