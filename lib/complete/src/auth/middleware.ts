/**
 * complete-local auth middleware glue over eloquentsurfaces/auth (SPEC §4.5).
 *
 * The shared `createAuthMiddleware(validator, { required:false, errorBody })`
 * resolves a Bearer token into the single `eqAuth` context value (read via
 * `getAuth(c)`). complete pairs it with the `requireAuth` hard gate below to
 * preserve the pre-adoption soft/hard split, and uses `openAiErrorBody` so
 * 401s keep complete's OpenAI envelope rather than the module default.
 */

import type { Context, MiddlewareHandler } from "hono";
import { getAuth } from "eloquentsurfaces/auth";
import { errorEnvelope } from "../server.js";

/**
 * The 401 body complete emits on any auth failure — the OpenAI
 * authentication-error envelope (SPEC §4.5). Passed as `errorBody` to the
 * shared `createAuthMiddleware`.
 */
export function openAiErrorBody(_c: Context): Response {
  return new Response(
    JSON.stringify(errorEnvelope("Unauthorized", "authentication_error")),
    { status: 401, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Hard auth gate for `/v1/*`. Built on `getAuth(c)` (the shared eqAuth
 * context). Mounted AFTER the resolve-only `createAuthMiddleware`.
 *
 * Preserves complete's documented master-key-unset behavior: when no
 * master key is configured, enforcement is disabled entirely and the gate
 * is a pass-through (pre-adoption `requireAuth(undefined)` semantics). When
 * a master key is configured, an unresolved `eqAuth` is a 401 with the
 * OpenAI envelope.
 */
export function requireAuth(masterKey?: string): MiddlewareHandler {
  return async (c, next) => {
    if (!masterKey) {
      return next();
    }
    if (getAuth(c) != null) {
      return next();
    }
    return c.json(errorEnvelope("Unauthorized", "authentication_error"), 401);
  };
}
