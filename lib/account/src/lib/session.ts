/**
 * Sealed session-cookie helpers for the account web auth gate (SPEC §13.5).
 *
 * Ported from `lib/polls/src/lib/auth.ts` so the account service is
 * self-contained — no cross-package import of polls auth code. The cookie
 * name `eq_account_session` is deliberately distinct from polls's
 * `ep_session` so a developer running both services on the same host in
 * dev does not see one shell's cookie accidentally satisfy the other.
 *
 * CRITICAL: every `c.header("Set-Cookie", ...)` call below MUST pass
 * `{ append: true }`. Hono's c.header() uses Headers.set() by default, which
 * replaces prior values — so the LAST Set-Cookie call would silently
 * overwrite all earlier ones. The polls service hit this exact bug in its
 * OAuth callback (returnTo cookie clear overwrote the session cookie) and
 * landed in an infinite redirect loop. See the comment block in
 * `lib/polls/src/lib/auth.ts`.
 *
 * SPEC §16.6 — __Host- cookie prefix in production:
 * When `secure` is true (NODE_ENV=production), the cookie name is
 * `__Host-eq_account_session`. The `__Host-` prefix enforces Secure,
 * Path=/, and no Domain attribute at the browser level. In local HTTP
 * development (secure=false) the plain `eq_account_session` name is used.
 */

import * as iron from "iron-webcrypto";
import type { Context } from "hono";

// iron-webcrypto's TS types expect a structural Crypto, which globalThis.crypto
// satisfies at runtime in Node 20+; the cast keeps the call site clean.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const crypto = globalThis.crypto as any;

export interface SessionData {
  /** account.specialists.id (uuid) — the owner's billing-root row. */
  specialistId: string;
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}

/** Plain cookie name used in local development (HTTP, no __Host- enforcement). */
const SESSION_COOKIE_DEV = "eq_account_session";
/**
 * Production cookie name with the __Host- prefix (SPEC §16.6).
 * The prefix forces Secure + Path=/ + no Domain at the browser level.
 */
const SESSION_COOKIE_PROD = "__Host-eq_account_session";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days, same as polls

/**
 * Return the correct session cookie name depending on the deployment mode.
 * `secure=true` → production (__Host- prefix); `secure=false` → dev (plain name).
 */
export function sessionCookieName(secure: boolean): string {
  return secure ? SESSION_COOKIE_PROD : SESSION_COOKIE_DEV;
}

export async function sealSession(
  data: SessionData,
  secret: string,
): Promise<string> {
  return iron.seal(crypto, data, secret, {
    ...iron.defaults,
    ttl: SESSION_TTL_SECONDS * 1000,
  });
}

export async function unsealSession(
  cookie: string,
  secret: string,
): Promise<SessionData | null> {
  try {
    const data = await iron.unseal(crypto, cookie, secret, {
      ...iron.defaults,
      ttl: SESSION_TTL_SECONDS * 1000,
    });
    return data as SessionData;
  } catch {
    return null;
  }
}

/** Best-effort cookie reader. Returns undefined for absent/blank cookies. */
export function getCookie(c: Context, name: string): string | undefined {
  const header = c.req.header("Cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

export function setSessionCookie(
  c: Context,
  value: string,
  opts: { secure: boolean; ttlSeconds?: number },
): void {
  const name = sessionCookieName(opts.secure);
  const secure = opts.secure ? "; Secure" : "";
  const ttl = opts.ttlSeconds ?? SESSION_TTL_SECONDS;
  c.header(
    "Set-Cookie",
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${secure}`,
    { append: true },
  );
}

export function clearSessionCookie(
  c: Context,
  opts: { secure: boolean },
): void {
  const name = sessionCookieName(opts.secure);
  const secure = opts.secure ? "; Secure" : "";
  c.header(
    "Set-Cookie",
    `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    { append: true },
  );
}

/**
 * Read + unseal the session cookie. Returns null when the cookie is missing
 * or has been tampered with (iron decrypt failure).
 * Accepts both the production (__Host-) and dev (plain) cookie names so the
 * gate works consistently in both environments.
 */
export async function getAuthenticatedUser(
  c: Context,
  secret: string,
  secure = false,
): Promise<SessionData | null> {
  // Try the environment-appropriate cookie name first.
  const cookie = getCookie(c, sessionCookieName(secure));
  if (!cookie) return null;
  return unsealSession(cookie, secret);
}

/**
 * Exported so tests / middleware can use the same cookie name.
 * @deprecated Use `sessionCookieName(secure)` instead to get the name that
 * matches the current deployment mode. This constant is preserved for
 * backward compatibility with existing tests that assert the dev cookie name.
 */
export const SESSION_COOKIE_NAME = SESSION_COOKIE_DEV;
