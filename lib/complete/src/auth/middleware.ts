import type { MiddlewareHandler } from "hono";

declare module "hono" {
  interface ContextVariableMap {
    eqAuthorized: boolean;
    /** Caller specialist UUID for non-master keys, or the configured master-caller fallback. */
    callerSpecialistId: string | null;
    /** Whether the request authenticated with the master ELOQUENT_API_KEY. */
    isMaster: boolean;
  }
}
import { errorEnvelope } from "../server.js";
import { hashKey, hasKeyPrefix } from "./keys.js";
import type { KeyStore } from "./store.js";

export interface ResolveAuthOptions {
  masterKey?: string;
  store?: KeyStore;
  /** Specialist id to attribute master-key calls to. Required when master can post jobs. */
  masterCallerSpecialistId?: string | null;
}

function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1];
}

export function resolveAuth(opts: ResolveAuthOptions): MiddlewareHandler {
  const { masterKey, store, masterCallerSpecialistId } = opts;

  return async (c, next) => {
    const token = extractBearerToken(c.req.header("authorization"));
    if (!token) return next();

    if (masterKey && token === masterKey) {
      c.set("eqAuthorized", true);
      c.set("isMaster", true);
      c.set("callerSpecialistId", masterCallerSpecialistId ?? null);
      return next();
    }

    if (!hasKeyPrefix(token) || !store) return next();

    const hash = hashKey(token);
    const meta = await store.getByHash(hash);
    if (!meta || meta.revoked) return next();

    c.set("eqAuthorized", true);
    c.set("isMaster", false);
    c.set("callerSpecialistId", meta.specialistId);
    void store.touchLastUsed(hash).catch(() => {});

    return next();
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
