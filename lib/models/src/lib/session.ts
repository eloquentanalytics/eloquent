/**
 * Sealed session-cookie helpers for the models service web auth gate.
 *
 * Mirrors lib/agents/src/lib/session.ts exactly, except:
 *   - Cookie name is `eq_models_session` (distinct from agents/account).
 */

import * as iron from "iron-webcrypto";
import type { Context } from "hono";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const crypto = globalThis.crypto as any;

export interface SessionData {
  specialistId: string;
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}

const SESSION_COOKIE = "eq_models_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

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

export async function getAuthenticatedUser(
  c: Context,
  secret: string,
): Promise<SessionData | null> {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) return null;
  return unsealSession(cookie, secret);
}

export const SESSION_COOKIE_NAME = SESSION_COOKIE;
