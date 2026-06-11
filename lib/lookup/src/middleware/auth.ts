/**
 * Auth middleware for the lookup service (SPEC §7).
 *
 * Re-exports the shared `createKeyValidator` + `createAuthMiddleware` from
 * `eloquentsurfaces/auth` (lib/surfaces/spec/auth.md §3). The module is the
 * single place lookup's auth is wired; `app.ts` constructs the validator and
 * passes it down.
 *
 * `requireMaster` reads `getAuth(c)?.isMaster` — the only sanctioned accessor
 * (never the retired `c.get("isMaster")` legacy key).
 */

import type { MiddlewareHandler } from "hono";
import { getAuth } from "eloquentsurfaces/auth";

export {
  createKeyValidator,
  createAuthMiddleware,
  AccountClient,
  type Sql,
  type AuthResult,
  type KeyValidator,
} from "eloquentsurfaces/auth";

/**
 * Gate for write/admin endpoints (SPEC §7.3): master key only in v1.
 * Place after `createAuthMiddleware` so `eqAuth` is set.
 */
export const requireMaster: MiddlewareHandler = async (c, next) => {
  if (!getAuth(c)?.isMaster) {
    return c.json({ error: "Master key required" }, 403);
  }
  return next();
};
