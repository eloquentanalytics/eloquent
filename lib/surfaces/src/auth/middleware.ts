/**
 * §3.3 Bearer-key middleware + the sanctioned `eqAuth` accessor.
 *
 * Resolves a Bearer token (then, optionally, a sealed session cookie) into a
 * single `eqAuth` context value. Bearer wins when both are present. Every
 * failure collapses to a uniform 401 body (overridable via `errorBody` for
 * complete's OpenAI envelope).
 */

import type { Context, MiddlewareHandler } from "hono";
import type { KeyValidator, AuthResult } from "./validator.js";
import { getCookie, unsealSession } from "./session.js";
import type { SessionBase } from "./session.js";

export const EQ_AUTH_KEY = "eqAuth";

export interface AuthMiddlewareOptions {
  /** default true — single mandatory middleware. */
  required?: boolean;
  /** accept a sealed session cookie as a fallback (account + polls pattern). */
  sessionSecret?: string;
  cookieName?: string;
  /** complete's OpenAI envelope; default is the uniform 401 below. */
  errorBody?: (c: Context) => Response;
}

/** The only sanctioned read of the auth context value. */
export function getAuth(c: Context): AuthResult | null {
  return (c.get(EQ_AUTH_KEY) as AuthResult | undefined) ?? null;
}

function bearerToken(c: Context): string | null {
  const header = c.req.header("Authorization");
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length);
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(
  v: KeyValidator,
  opts: AuthMiddlewareOptions = {},
): MiddlewareHandler {
  const required = opts.required ?? true;
  const sessionSecret = opts.sessionSecret;
  const cookieName = opts.cookieName;
  const errorBody = opts.errorBody;

  function fail(c: Context, missing: boolean): Response {
    if (errorBody) return errorBody(c);
    const body = missing
      ? { error: "Authentication required" }
      : { error: "Invalid or revoked API key" };
    return new Response(JSON.stringify(body), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  return async (c, next) => {
    const token = bearerToken(c);

    // Bearer wins.
    if (token) {
      const result = await v.validate(token);
      if (result) {
        c.set(EQ_AUTH_KEY, result);
        return next();
      }
      // A presented-but-invalid token is a hard failure even in resolve-only
      // mode is NOT desired: §3.3 says required:false resolves-only. But a bad
      // token with required:true is "Invalid or revoked API key".
      if (required) return fail(c, false);
      return next();
    }

    // Optional sealed-session fallback.
    if (sessionSecret && cookieName) {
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
    }

    if (required) return fail(c, true);
    return next();
  };
}
