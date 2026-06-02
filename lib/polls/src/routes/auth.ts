import { Hono } from "hono";
import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { jwtVerify, createRemoteJWKSet } from "jose";
import { config, resolveOrigin } from "../config.js";
import { db, users } from "../db.js";
import { ensureStripeCustomer, createCreditGrant } from "../lib/stripe.js";

const JWKS = createRemoteJWKSet(
  new URL(`https://${config.AUTH0_DOMAIN}/.well-known/jwks.json`)
);
import {
  sealSession,
  setSessionCookie,
  clearSessionCookie,
  getAuthenticatedUser,
  getCookie,
} from "../lib/auth.js";
import type { SessionData } from "../lib/auth.js";

const auth = new Hono();

/** Validate that a returnTo value is a safe relative path (no open redirect). */
function isRelativePath(path: string): boolean {
  if (!path || !path.startsWith("/")) return false;
  if (/^\/[\/\\]/.test(path)) return false;
  try {
    const url = new URL(path, "http://localhost");
    return url.hostname === "localhost";
  } catch { return false; }
}

// GET /api/auth/login — redirect to Auth0
auth.get("/api/auth/login", (c) => {
  const baseUrl = resolveOrigin(c.req.url);
  const state = nanoid();
  const secure = config.NODE_ENV !== "development" ? "; Secure" : "";
  const res = c.redirect(`https://${config.AUTH0_DOMAIN}/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: config.AUTH0_CLIENT_ID,
    redirect_uri: `${baseUrl}/api/auth/callback`,
    scope: "openid profile email",
    state,
  })}`);
  res.headers.append("Set-Cookie", `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);

  // Persist returnTo so callback can redirect back after login
  const returnTo = c.req.query("returnTo") || "";
  if (isRelativePath(returnTo)) {
    res.headers.append("Set-Cookie", `oauth_return_to=${encodeURIComponent(returnTo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
  }

  return res;
});

// GET /api/auth/callback — exchange code for tokens
auth.get("/api/auth/callback", async (c) => {
  // Verify OAuth state to prevent CSRF
  const stateParam = c.req.query("state");
  const stateCookie = getCookie(c, "oauth_state");
  if (!stateParam || !stateCookie || stateParam !== stateCookie) {
    return c.json({ error: "Invalid OAuth state" }, 403);
  }
  // Clear the state cookie.
  // CRITICAL: ALL c.header("Set-Cookie", ...) calls in this handler MUST use
  // { append: true }. Hono's c.header() replaces by default — without append,
  // only the last Set-Cookie survives and the session cookie is silently dropped,
  // causing an infinite login redirect loop. See also: src/lib/auth.ts.
  const secure = config.NODE_ENV !== "development" ? "; Secure" : "";
  c.header("Set-Cookie", `oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`, { append: true });

  const code = c.req.query("code");
  if (!code) {
    return c.json({ error: "Missing authorization code" }, 400);
  }

  // Exchange code for tokens — redirect_uri must match the /authorize request exactly
  const baseUrl = resolveOrigin(c.req.url);
  const tokenRes = await fetch(`https://${config.AUTH0_DOMAIN}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: config.AUTH0_CLIENT_ID,
      client_secret: config.AUTH0_CLIENT_SECRET,
      code,
      redirect_uri: `${baseUrl}/api/auth/callback`,
    }),
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text();
    console.error("Token exchange failed:", text);
    return c.json({ error: "Authentication failed" }, 401);
  }

  const tokens = await tokenRes.json() as { id_token: string; access_token: string };

  // Verify and decode ID token (JWT) via Auth0 JWKS
  let payload: { sub: string; email: string; name?: string; picture?: string };
  try {
    const { payload: verified } = await jwtVerify(tokens.id_token, JWKS, {
      issuer: `https://${config.AUTH0_DOMAIN}/`,
      audience: config.AUTH0_CLIENT_ID,
    });
    payload = verified as unknown as typeof payload;
  } catch (err) {
    console.error("ID token verification failed:", err);
    return c.json({ error: "Invalid ID token" }, 401);
  }

  // Upsert user
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.auth0UserId, payload.sub))
    .limit(1);

  let userId: string;
  if (existing.length > 0) {
    userId = existing[0].id;
    await db
      .update(users)
      .set({ email: payload.email, updatedAt: new Date() })
      .where(eq(users.id, userId));
  } else {
    const [newUser] = await db
      .insert(users)
      .values({
        auth0UserId: payload.sub,
        email: payload.email,
      })
      .returning();
    userId = newUser.id;

    // Welcome credit: grant $1.00 (100 cents) to new users.
    // Surface: src/surfaces/free_trial_credits_surface.ts (free_trial_credits_surface)
    try {
      const stripeCustomerId = await ensureStripeCustomer(userId, payload.email);
      await createCreditGrant(stripeCustomerId, 100, `welcome-${userId}`, "promotional");
    } catch (err) {
      console.error("Failed to grant welcome credits for new user:", userId, err);
    }
  }

  // Create session
  const sessionData: SessionData = {
    userId,
    auth0UserId: payload.sub,
    email: payload.email,
    name: payload.name,
    picture: payload.picture,
  };

  const sealed = await sealSession(sessionData);
  setSessionCookie(c, sealed);

  // Redirect to returnTo path if it was stored during login, otherwise /dashboard
  const returnToCookie = getCookie(c, "oauth_return_to");
  const returnToPath = returnToCookie ? decodeURIComponent(returnToCookie) : "";
  const redirectPath = isRelativePath(returnToPath) ? returnToPath : "/dashboard";

  // Clear the returnTo cookie
  c.header("Set-Cookie", `oauth_return_to=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`, { append: true });

  return c.redirect(redirectPath);
});

// GET /api/auth/logout
auth.get("/api/auth/logout", (c) => {
  clearSessionCookie(c);
  const baseUrl = resolveOrigin(c.req.url);
  const params = new URLSearchParams({
    client_id: config.AUTH0_CLIENT_ID,
    returnTo: baseUrl,
  });
  return c.redirect(`https://${config.AUTH0_DOMAIN}/v2/logout?${params}`);
});

// GET /api/auth/me — return current user
auth.get("/api/auth/me", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) {
    return c.json({ error: "Not authenticated" }, 401);
  }
  return c.json({
    userId: user.userId,
    email: user.email,
    name: user.name,
    picture: user.picture,
  });
});

// GET /dev-login — auto-login for local development (browser-friendly)
auth.get("/dev-login", async (c) => {
  if (!config.E2E_TEST_MODE) {
    return c.json({ error: "Test mode not enabled" }, 403);
  }

  // Upsert a dev user
  const devAuth0Id = "test|dev-local";
  const devEmail = "dev@localhost.test";
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.auth0UserId, devAuth0Id))
    .limit(1);

  let userId: string;
  if (existing.length > 0) {
    userId = existing[0].id;
  } else {
    const [newUser] = await db
      .insert(users)
      .values({ auth0UserId: devAuth0Id, email: devEmail })
      .returning();
    userId = newUser.id;
  }

  const sessionData: SessionData = {
    userId,
    auth0UserId: devAuth0Id,
    email: devEmail,
  };

  c.header(
    "Set-Cookie",
    `test-session-user-id=${encodeURIComponent(JSON.stringify(sessionData))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${config.NODE_ENV !== "development" ? "; Secure" : ""}`
  );
  return c.redirect("/");
});

// POST /api/auth/test-login — test mode only
auth.post("/api/auth/test-login", async (c) => {
  if (!config.E2E_TEST_MODE) {
    return c.json({ error: "Test mode not enabled" }, 403);
  }

  const body = await c.req.json<{ user_id: string; email: string }>();
  const sessionData: SessionData = {
    userId: body.user_id,
    auth0UserId: `test|${body.user_id}`,
    email: body.email,
  };

  c.header(
    "Set-Cookie",
    `test-session-user-id=${encodeURIComponent(JSON.stringify(sessionData))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${config.NODE_ENV !== "development" ? "; Secure" : ""}`
  );
  return c.json({ ok: true });
});

export { auth };
