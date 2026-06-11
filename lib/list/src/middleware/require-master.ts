/**
 * requireMaster — the list-local master gate (SPEC §8.2).
 *
 * Built on the shared auth context: place AFTER the eloquentsurfaces/auth
 * middleware on master-gated routes (write/admin endpoints, SPEC §8.2).
 * Reads getAuth(c) — never the retired legacy context keys.
 */

import type { MiddlewareHandler } from "hono";
import { getAuth } from "eloquentsurfaces/auth";

export const requireMaster: MiddlewareHandler = async (c, next) => {
  if (!getAuth(c)?.isMaster) {
    return c.json({ error: "Master key required" }, 403);
  }
  return next();
};
