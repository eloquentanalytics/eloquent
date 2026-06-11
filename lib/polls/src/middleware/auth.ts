/**
 * API auth middleware — re-exported from the shared eloquentsurfaces/auth
 * instances (SPEC §1.2). polls hosts no auth implementation of its own:
 * `requireAuth`/`optionalAuth` are built by `createPollsAuth` on
 * `createAuthMiddleware` with the sealed `ep_session` cookie fallback.
 *
 * The legacy per-request context keys (`user`, `userId`) are RETIRED, not
 * aliased — route handlers read the resolved principal through `getAuth(c)`
 * (re-exported from eloquentsurfaces/auth). Only `requestId` (stamped by the
 * surfaces request logger) remains on the Hono context.
 */

declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
  }
}

export { requireAuth, optionalAuth } from "../lib/auth-instances.js";
