/**
 * Sealed session-cookie helpers for the tail service Auth0 web gate.
 *
 * Ported from `lib/account/src/lib/session.ts` so the tail service is
 * self-contained — no cross-package import of account/polls auth code. The
 * cookie name `eq_tail_session` is deliberately distinct from the account
 * shell's `eq_account_session` so a browser holding cookies for both
 * subdomains can never have one shell's cookie satisfy the other.
 *
 * Tail does not have a specialist concept — the session carries the bare
 * minimum identity needed by the four /api/auth/* routes and the
 * /api/auth/me JSON read.
 *
 * CRITICAL: every `c.header("Set-Cookie", ...)` call below MUST pass
 * `{ append: true }`. Hono's c.header() uses Headers.set() by default, which
 * replaces prior values — so the LAST Set-Cookie call would silently
 * overwrite all earlier ones. The polls service hit this exact bug in its
 * OAuth callback (returnTo cookie clear overwrote the session cookie) and
 * landed in an infinite redirect loop.
 */

import * as iron from "iron-webcrypto";
import type { Context } from "hono";

// iron-webcrypto's TS types expect a structural Crypto, which globalThis.crypto
// satisfies at runtime in Node 20+; the cast keeps the call site clean.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const crypto = globalThis.crypto as any;

export interface SessionData {
  auth0UserId: string;
  email?: string;
  name?: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_COOKIE = "eq_tail_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days, same as account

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
  const secure = opts.secure ? "; Secure" : "";
  const ttl = opts.ttlSeconds ?? SESSION_TTL_SECONDS;
  c.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${secure}`,
    { append: true },
  );
}

export function clearSessionCookie(
  c: Context,
  opts: { secure: boolean },
): void {
  const secure = opts.secure ? "; Secure" : "";
  c.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    { append: true },
  );
}

/**
 * Read + unseal the session cookie. Returns null when the cookie is missing
 * or has been tampered with (iron decrypt failure).
 */
export async function getAuthenticatedUser(
  c: Context,
  secret: string,
): Promise<SessionData | null> {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) return null;
  return unsealSession(cookie, secret);
}

/** Exported so tests / middleware can use the same cookie name. */
export const SESSION_COOKIE_NAME = SESSION_COOKIE;
