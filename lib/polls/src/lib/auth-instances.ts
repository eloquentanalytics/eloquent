/**
 * Production singletons for polls' auth (SPEC §1–§2).
 *
 * Wires the createPollsAuth factory and the shared AccountClient from the
 * real config + the underlying postgres.js client. app.ts, the middleware,
 * and the account-facing routes import these instances; tests construct
 * createPollsAuth directly with fakes instead.
 */

import { config, resolveOrigin } from "../config.js";
import { pgClient } from "../db.js";
import { log } from "./logger.js";
import { AccountClient } from "eloquentsurfaces/auth";
import type { Sql } from "eloquentsurfaces/auth";
import { createPollsAuth } from "./auth-module.js";

/** SPEC §2 — the only account write/read-over-HTTP path. */
export const accountClient = new AccountClient({
  baseUrl: config.ACCOUNT_BASE_URL,
  apiKey: config.ACCOUNT_API_KEY,
  ...(config.ACCOUNT_INTERNAL_SECRET ? { internalSecret: config.ACCOUNT_INTERNAL_SECRET } : {}),
  logger: log,
});

/** SPEC §1 — validator + requireAuth/optionalAuth + OIDC routes. */
export const pollsAuth = createPollsAuth({
  // The validator needs the raw postgres.js tagged-template client (SPEC §1.1).
  db: pgClient as unknown as Sql,
  accountClient,
  accountBaseUrl: config.ACCOUNT_BASE_URL,
  appBaseUrl: config.APP_BASE_URL,
  auth0Secret: config.AUTH0_SECRET,
  auth0Domain: config.AUTH0_DOMAIN,
  auth0ClientId: config.AUTH0_CLIENT_ID,
  auth0ClientSecret: config.AUTH0_CLIENT_SECRET,
  secureCookies: config.NODE_ENV !== "development",
  e2eTestMode: config.E2E_TEST_MODE,
  resolveBaseUrl: (c) => resolveOrigin(c.req.url),
  logger: log,
});

export const { requireAuth, optionalAuth, oidc } = pollsAuth;
