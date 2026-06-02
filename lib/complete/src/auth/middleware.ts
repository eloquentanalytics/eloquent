import type { MiddlewareHandler } from "hono";

declare module "hono" {
  interface ContextVariableMap {
    eqAuthorized: boolean;
  }
}
import { errorEnvelope } from "../server.js";
import { hashKey, isValidKey } from "./keys.js";
import type { KeyStore } from "./store.js";

export interface ResolveAuthOptions {
  masterKey?: string;
  store?: KeyStore;
}

function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1];
}

export function resolveAuth(opts: ResolveAuthOptions): MiddlewareHandler {
  const { masterKey, store } = opts;

  return async (c, next) => {
    const token = extractBearerToken(c.req.header("authorization"));
    if (token) {
      const valid = await isValidKey(token, { masterKey, store });
      if (valid) {
        c.set("eqAuthorized", true);
        // Best-effort lastUsedAt for issued keys (not master)
        if (store && masterKey && token !== masterKey && token.startsWith("eqk-")) {
          const hash = hashKey(token);
          void store.touchLastUsed(hash).catch(() => {});
        }
      }
    }
    await next();
  };
}

export function requireAuth(masterKey?: string): MiddlewareHandler {
  return async (c, next) => {
    if (!masterKey) {
      return next();
    }
    if (c.get("eqAuthorized") === true) {
      return next();
    }
    return c.json(
      errorEnvelope("Unauthorized", "authentication_error"),
      401,
    );
  };
}

export function masterOnly(masterKey?: string): MiddlewareHandler {
  return async (c, next) => {
    if (!masterKey) {
      return c.json(
        errorEnvelope(
          "Key management requires ELOQUENT_API_KEY",
          "server_error",
        ),
        503,
      );
    }
    const token = extractBearerToken(c.req.header("authorization"));
    if (!token || token !== masterKey) {
      return c.json(
        errorEnvelope("Unauthorized", "authentication_error"),
        401,
      );
    }
    await next();
  };
}
