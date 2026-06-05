import type { MiddlewareHandler } from "hono";
import { getAuthenticatedUser } from "../lib/auth.js";
import type { SessionData } from "../lib/auth.js";
import { lookupApiKeyFromAccount } from "../lib/account-reads.js";

// Type augmentation for Hono context
declare module "hono" {
  interface ContextVariableMap {
    user: SessionData;
    userId: string;
    requestId: string;
  }
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  // Strategy 1: Session cookie
  const user = await getAuthenticatedUser(c);
  if (user) {
    c.set("user", user);
    c.set("userId", user.userId);
    await next();
    return;
  }

  // Strategy 2: Bearer API key
  const authHeader = c.req.header("Authorization");
  const apiKeyUser = await lookupApiKeyFromAccount(authHeader);
  if (apiKeyUser) {
    const sessionData: SessionData = {
      userId: apiKeyUser.userId,
      auth0UserId: "", // Not available via API key
      email: apiKeyUser.email,
    };
    c.set("user", sessionData);
    c.set("userId", apiKeyUser.userId);
    await next();
    return;
  }

  return c.json({ error: "Authentication required" }, 401);
};

/** Like requireAuth but calls next() instead of 401 when no auth found. */
export const optionalAuth: MiddlewareHandler = async (c, next) => {
  const user = await getAuthenticatedUser(c);
  if (user) {
    c.set("user", user);
    c.set("userId", user.userId);
    await next();
    return;
  }

  const authHeader = c.req.header("Authorization");
  const apiKeyUser = await lookupApiKeyFromAccount(authHeader);
  if (apiKeyUser) {
    const sessionData: SessionData = {
      userId: apiKeyUser.userId,
      auth0UserId: "",
      email: apiKeyUser.email,
    };
    c.set("user", sessionData);
    c.set("userId", apiKeyUser.userId);
    await next();
    return;
  }

  // No auth — proceed without setting userId
  await next();
};
