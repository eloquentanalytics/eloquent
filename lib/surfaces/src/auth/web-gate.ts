/**
 * §5 Web gate.
 *
 * Order (per the triplicated contract): non-gated paths pass through; Bearer
 * token → validator.validate (no inline SQL); valid sealed session cookie;
 * otherwise 302 to `<loginPath>?returnTo=<encodeURIComponent(path)>`. Success
 * sets the same `eqAuth` context key as §3.3. Master-key acceptance at the
 * gate follows the service's API-auth config (the shared validator).
 */

import type { Context, MiddlewareHandler } from "hono";
import type { KeyValidator, AuthResult } from "./validator.js";
import { getCookie, unsealSession } from "./session.js";
import type { SessionBase } from "./session.js";
import { EQ_AUTH_KEY } from "./middleware.js";

export interface WebGateOptions {
  /** Same instance as the API middleware's validator. */
  validator: KeyValidator;
  sessionSecret: string;
  cookieName: string;
  /** default ["/", "/app", "/app/"]. */
  gatedPaths?: string[];
  /** default "/api/auth/login". */
  loginPath?: string;
}

export function createWebGate(opts: WebGateOptions): MiddlewareHandler {
  const { validator, sessionSecret, cookieName } = opts;
  const gated = new Set(opts.gatedPaths ?? ["/", "/app", "/app/"]);
  const loginPath = opts.loginPath ?? "/api/auth/login";

  return async (c: Context, next) => {
    const path = c.req.path;

    // Non-gated paths: pass through untouched.
    if (!gated.has(path)) return next();

    // Bearer bypass — reuses the shared validator so failure modes (master
    // key, service key) match the API middleware exactly.
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice("Bearer ".length);
      if (token) {
        const result = await validator.validate(token);
        if (result) {
          c.set(EQ_AUTH_KEY, result);
          return next();
        }
      }
      return redirectToLogin(c, loginPath, path);
    }

    // Sealed session cookie path (browser users who completed OAuth).
    const cookie = getCookie(c, cookieName);
    if (cookie) {
      const session = await unsealSession<SessionBase>(cookie, sessionSecret);
      if (session) {
        const result: AuthResult = {
          specialistId: session.specialistId,
          email: session.email,
          isMaster: false,
          isOwner: false,
          method: "session",
        };
        c.set(EQ_AUTH_KEY, result);
        return next();
      }
    }

    return redirectToLogin(c, loginPath, path);
  };
}

function redirectToLogin(c: Context, loginPath: string, path: string): Response {
  const returnTo = encodeURIComponent(path);
  return c.redirect(`${loginPath}?returnTo=${returnTo}`, 302);
}
