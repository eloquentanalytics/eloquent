/**
 * billing-guard.ts — SPEC §1.3a
 *
 * `requireAuth` is generic: it passes any authenticated principal,
 * including sessions whose `specialistId` is null (the dev-login
 * anonymous session). Billing-bearing routes call this helper at their
 * top to reject such sessions with 403 Forbidden before any billing
 * call is made.
 *
 * 403 (not 401): the request is authenticated; the principal simply
 * lacks authorization to bill (there is no account record to charge).
 */

import type { Context } from "hono";
import { getAuth } from "eloquentsurfaces/auth";

/**
 * Returns a 403 Response when the session's specialistId is null,
 * otherwise returns null (caller continues).
 *
 * Usage in a billing-bearing route handler:
 *
 *   const guard = requireSpecialistId(c);
 *   if (guard) return guard;
 */
export function requireSpecialistId(c: Context): Response | null {
  const auth = getAuth(c);
  if (!auth?.specialistId) {
    return c.json(
      { error: "Forbidden: authenticated session has no specialist account" },
      403,
    );
  }
  return null;
}
