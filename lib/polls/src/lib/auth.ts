import * as iron from "iron-webcrypto";
import { config } from "../config.js";
import type { Context } from "hono";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const crypto = globalThis.crypto as any;

export interface SessionData {
  userId: string;
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}

const SESSION_COOKIE = "ep_session";
const SESSION_TTL = 60 * 60 * 24 * 7; // 7 days

export async function sealSession(data: SessionData): Promise<string> {
  return iron.seal(crypto, data, config.AUTH0_SECRET, {
    ...iron.defaults,
    ttl: SESSION_TTL * 1000,
  });
}

export async function unsealSession(cookie: string): Promise<SessionData | null> {
  try {
    const data = await iron.unseal(crypto, cookie, config.AUTH0_SECRET, {
      ...iron.defaults,
      ttl: SESSION_TTL * 1000,
    });
    return data as SessionData;
  } catch {
    return null;
  }
}

export async function getAuthenticatedUser(c: Context): Promise<SessionData | null> {
  // Check test mode first
  if (config.E2E_TEST_MODE) {
    const testCookie = getCookie(c, "test-session-user-id");
    if (testCookie) {
      try {
        return JSON.parse(testCookie) as SessionData;
      } catch {
        // fall through
      }
    }
  }

  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) return null;
  return unsealSession(cookie);
}

// CRITICAL: { append: true } is required on ALL c.header("Set-Cookie", ...) calls.
// Hono's c.header() REPLACES the previous value by default (uses Headers.set()).
// Without { append: true }, the LAST c.header("Set-Cookie", ...) call in a handler
// silently overwrites all earlier Set-Cookie headers. In the OAuth callback this
// caused an infinite redirect loop: the returnTo cookie clear overwrote the session
// cookie, so the browser never received it.
// See also: src/routes/auth.ts callback handler for the same pattern.
export function setSessionCookie(c: Context, value: string): void {
  const secure = config.NODE_ENV !== "development" ? "; Secure" : "";
  c.header("Set-Cookie", `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}${secure}`, { append: true });
}

export function clearSessionCookie(c: Context): void {
  const secure = config.NODE_ENV !== "development" ? "; Secure" : "";
  c.header("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`, { append: true });
}

export function getCookie(c: Context, name: string): string | undefined {
  const header = c.req.header("Cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}
