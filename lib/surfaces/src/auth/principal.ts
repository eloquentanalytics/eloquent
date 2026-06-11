/**
 * §7 Principal bridging.
 *
 * `principalFromAuth(c)` reads the `eqAuth` context key and maps it to the
 * surfaces `Principal` so every service passes a real `resolvePrincipal` to
 * `mountAll`, ending the anonymous stub.
 */

import type { Principal } from "../types.js";
import type { AuthResult } from "./validator.js";

/** Minimal context shape: only `get` is needed to read `eqAuth`. */
export interface AuthContextLike {
  get(key: string): unknown;
}

export function principalFromAuth(c: AuthContextLike): Principal {
  const auth = c.get("eqAuth") as AuthResult | null | undefined;
  if (!auth) return { kind: "anonymous" };
  if (auth.specialistId) return { kind: "agent", id: auth.specialistId };
  if (auth.isMaster) return { kind: "agent", id: "master" };
  return { kind: "anonymous" };
}
