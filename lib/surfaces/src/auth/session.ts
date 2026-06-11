/**
 * §4.3 Sealing contract + cookie helpers.
 *
 * iron-webcrypto with `iron.defaults` (AES-256-CBC + HMAC-SHA256),
 * ttl 604800*1000, password = sealSecret verbatim.
 *
 * CRITICAL: every Set-Cookie write MUST use append semantics. Hono's
 * c.header() replaces by default — the replace-default caused polls'
 * redirect-loop bug (a returnTo-clear cookie silently overwrote the session
 * cookie). This is a contract item; see lib/account/src/lib/session.ts.
 */

import * as iron from "iron-webcrypto";
import type { Context } from "hono";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface SessionBase {
  /** null where no specialist concept (tail). */
  specialistId: string | null;
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}

const sealOpts = { ...iron.defaults, ttl: SESSION_TTL_SECONDS * 1000 };

export async function sealSession<T>(data: T, secret: string): Promise<string> {
  return iron.seal(data, secret, sealOpts);
}

export async function unsealSession<T>(
  cookie: string,
  secret: string,
): Promise<T | null> {
  try {
    const data = await iron.unseal(cookie, secret, sealOpts);
    return data as T;
  } catch {
    return null;
  }
}

/** Best-effort cookie reader. Returns undefined for absent/blank cookies. */
export function getCookie(c: Context, name: string): string | undefined {
  const header = c.req.header("Cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match && match[1] !== undefined ? decodeURIComponent(match[1]) : undefined;
}

/**
 * Build the session cookie string with the exact §4.3 flag set:
 * `Path=/; HttpOnly; SameSite=Lax; Max-Age=<ttl>` plus `; Secure` iff secure.
 */
export function buildSessionCookie(
  name: string,
  value: string,
  opts: { secure: boolean; ttlSeconds?: number },
): string {
  const secure = opts.secure ? "; Secure" : "";
  const ttl = opts.ttlSeconds ?? SESSION_TTL_SECONDS;
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${secure}`;
}

/** Set the sealed session cookie. ALWAYS appends (never replaces). */
export function setSessionCookie(
  c: Context,
  name: string,
  value: string,
  opts: { secure: boolean; ttlSeconds?: number },
): void {
  c.header("Set-Cookie", buildSessionCookie(name, value, opts), { append: true });
}

/** Clear a cookie. ALWAYS appends. */
export function clearCookie(
  c: Context,
  name: string,
  opts: { secure: boolean },
): void {
  const secure = opts.secure ? "; Secure" : "";
  c.header(
    "Set-Cookie",
    `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    { append: true },
  );
}
