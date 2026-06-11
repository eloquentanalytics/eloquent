/**
 * polls' adoption of the shared platform auth module (SPEC §1–§2 /
 * lib/surfaces/spec/auth.md). One KeyValidator + requireAuth/optionalAuth
 * (with the ep_session sealed-cookie fallback), one createOidcAuth with the
 * polls HTTP-provision identity rule, and one shared AccountClient — all
 * constructed from injected deps so tests can drive the real wiring with
 * fakes at the process boundary (tests/integration/_auth-module-setup.ts).
 *
 * polls hosts no auth implementation of its own: no hand-rolled bearer
 * middleware, no Auth0/OIDC routes, no session sealing, no bespoke account
 * HTTP client, no direct account.api_keys reads/writes.
 */

import type { MiddlewareHandler } from "hono";
import {
  AccountClient,
  AccountClientError,
  createKeyValidator,
  createAuthMiddleware,
  createOidcAuth,
  getAuth,
  type Sql,
  type KeyValidator,
  type OidcAuth,
  type SessionBase,
} from "eloquentsurfaces/auth";
import type { Logger } from "eloquentsurfaces/logger";
import type { Context } from "hono";
import type { JWTPayload } from "jose";

/** SPEC §1.3 — polls' session keeps the module shape; userId→specialistId. */
export interface PollSession extends SessionBase {
  specialistId: string | null;
  auth0UserId: string;
  email: string;
  name?: string;
  picture?: string;
}

/** SPEC §1.4 — the polls session cookie name (kept). */
export const SESSION_COOKIE_NAME = "ep_session";

export interface PollsAuthDeps {
  /** The UNDERLYING postgres.js client (pgClient), not Drizzle (SPEC §1.1). */
  db: Sql;
  /** The shared eloquentsurfaces/auth AccountClient (SPEC §2). */
  accountClient: AccountClientLike;
  /** Origin of the account service (unused by the factory directly today). */
  accountBaseUrl: string;
  appBaseUrl: string;
  /** AUTH0_SECRET — seals ep_session and OIDC sessions. */
  auth0Secret: string;
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  /** `NODE_ENV !== "development"` in production. */
  secureCookies: boolean;
  /** Mounts the module's sealed /dev-login + /api/auth/test-login. */
  e2eTestMode: boolean;
  /** resolveOrigin(req.url) against allowedOrigins (SPEC §1.4). */
  resolveBaseUrl: (c: Context) => string;
  /** Structured service logger (auth paths never console.*, SPEC §4 change 7). */
  logger?: Logger;
  /** Test seam: routes the OIDC token exchange + JWKS fetches. */
  oidcFetchImpl?: typeof fetch;
}

/**
 * The subset of the shared AccountClient surface this factory's identity
 * rule depends on — lets tests inject a recording fake.
 */
export interface AccountClientLike {
  touchLastUsed(keyHash: string): void;
  createSpecialist(input: {
    auth0UserId: string;
    email: string;
  }): Promise<Record<string, unknown>>;
  ensureCustomer(input: {
    specialistId: string;
    email: string;
  }): Promise<Record<string, unknown>>;
  creditBilling(input: {
    specialistId: string;
    amountCents: number;
    idempotencyKey: string;
    category?: string;
  }): Promise<Record<string, unknown>>;
}

export interface PollsAuth {
  validator: KeyValidator;
  /** Mandatory auth (session cookie OR bearer); 401s otherwise. */
  requireAuth: MiddlewareHandler;
  /** Resolve-only; never 401 — used by the free-poll path. */
  optionalAuth: MiddlewareHandler;
  /** createOidcAuth result (routes + getSession + seal/unseal). */
  oidc: OidcAuth<PollSession>;
}

export function createPollsAuth(deps: PollsAuthDeps): PollsAuth {
  const {
    db,
    accountClient,
    appBaseUrl,
    auth0Secret,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    secureCookies,
    e2eTestMode,
    resolveBaseUrl,
    logger,
    oidcFetchImpl,
  } = deps;

  const authLog = logger?.child({ route: "auth" });

  // SPEC §1.1 — one validator. No master key on the polls API. last_used_at
  // is delegated through accountClient.touchLastUsed (SPEC §1.5).
  const validator = createKeyValidator({
    db,
    schema: "account",
    onValidKey: (keyHash) => accountClient.touchLastUsed(keyHash),
  });

  // SPEC §1.2 — requireAuth/optionalAuth accept a sealed ep_session cookie
  // as a fallback (Bearer wins). The module sets the single eqAuth context
  // value; routes read it via getAuth(c).
  const requireAuth = createAuthMiddleware(validator, {
    required: true,
    sessionSecret: auth0Secret,
    cookieName: SESSION_COOKIE_NAME,
  });
  const optionalAuth = createAuthMiddleware(validator, {
    required: false,
    sessionSecret: auth0Secret,
    cookieName: SESSION_COOKIE_NAME,
  });

  // SPEC §1.4 — OIDC login + sealed sessions. The identity rule provisions
  // the specialist over HTTP (never an in-process write) and grants the
  // welcome credit on is_new.
  const oidc = createOidcAuth<PollSession>({
    cookieName: SESSION_COOKIE_NAME,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    sealSecret: auth0Secret,
    appBaseUrl,
    resolveBaseUrl,
    defaultRedirect: "/dashboard",
    secureCookies,
    e2eTestMode,
    ...(logger ? { logger } : {}),
    ...(oidcFetchImpl ? { fetchImpl: oidcFetchImpl } : {}),

    onVerifiedIdentity: async (claims: JWTPayload) => {
      const sub = typeof claims.sub === "string" ? claims.sub : "";
      const email = typeof claims["email"] === "string" ? (claims["email"] as string) : "";

      // HTTP upsert (bearer-only) — replaces the retired accountUpsertSpecialist.
      const upsert = (await accountClient.createSpecialist({
        auth0UserId: sub,
        email,
      })) as { specialist?: { id?: string }; is_new?: boolean };
      const specialistId = upsert.specialist?.id ?? "";
      const isNew = upsert.is_new === true;

      // SPEC §1.4 step 2 — welcome credit on is_new. GATED (needs
      // ACCOUNT_INTERNAL_SECRET): when the secret is absent the gated calls
      // throw synchronously; log a warning and SKIP — never fail login.
      if (isNew && specialistId) {
        try {
          await accountClient.ensureCustomer({ specialistId, email });
          await accountClient.creditBilling({
            specialistId,
            amountCents: 100,
            idempotencyKey: `welcome-${specialistId}`,
            category: "promotional",
          });
        } catch (err) {
          if (err instanceof AccountClientError && err.status === 0) {
            authLog?.warn(
              { specialist_id: specialistId },
              "welcome_credit_skipped_no_internal_secret",
            );
          } else {
            authLog?.error(
              { err, specialist_id: specialistId },
              "welcome_credit_grant_failed",
            );
          }
        }
      }

      return {
        specialistId: specialistId || null,
        auth0UserId: sub,
        email: email || "",
        ...(typeof claims["name"] === "string" ? { name: claims["name"] as string } : {}),
        ...(typeof claims["picture"] === "string" ? { picture: claims["picture"] as string } : {}),
      };
    },
  });

  return { validator, requireAuth, optionalAuth, oidc };
}

/** Re-exported for call sites migrating off c.get("userId"/"user"). */
export { getAuth, AccountClient, AccountClientError };
