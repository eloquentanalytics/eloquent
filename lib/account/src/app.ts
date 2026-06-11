import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import {
  billingBalanceSurface,
  createLogger,
  defaultSink,
  mountAll,
  registerSurface,
  resetSurfaces,
  siweWalletAuthSurface,
  stripeCheckoutSurface,
  x402DepositSurface,
} from "eloquentsurfaces";
import type { Logger } from "eloquentsurfaces";
import { honoAdapter, installHonoLogging } from "eloquentsurfaces/hono";
import type {
  Backend,
  Principal,
  RequestContext,
  ToolCall,
  ToolHandler as SurfaceToolHandler,
} from "eloquentsurfaces";
import { createAuthMiddleware, createRequireOwner } from "./middleware/auth.js";
import { createInternalGate } from "./middleware/internal-gate.js";
import { createWebGateMiddleware } from "./middleware/web-gate.js";
import { createHealthRoutes } from "./routes/health.js";
import { createSpecialistRoutes } from "./routes/specialists.js";
import { createKeyRoutes } from "./routes/keys.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createWebhookRoutes } from "./routes/webhooks.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createAccountBackend, type ToolHandler } from "./backend.js";
import { registerAccountWebSurfaces, type AccountWebOptions } from "./web/mount.js";

export interface AppDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripeWebhookSecret: string;
  serviceFeeRate: number;
  internalIpAllowlist: string;
  internalSecret: string;
  internalClockSkewSeconds: number;
  internalTrustProxy: boolean;
  x402FacilitatorUrl: string;
  x402ReceiveAddress: string;
  x402Network: string;
  x402Asset: string;
  /** Auth0 tenant domain (e.g. `eloquent.us.auth0.com`). */
  auth0Domain: string;
  /** Auth0 application client id. */
  auth0ClientId: string;
  /** Auth0 application client secret. */
  auth0ClientSecret: string;
  /** Secret used to seal the session cookie (iron-webcrypto). */
  auth0Secret: string;
  /** Canonical base URL of this deployment; must match Auth0 callback. */
  appBaseUrl: string;
  /**
   * SIWE configuration knobs (SPEC §15). Optional — when omitted, the
   * backend derives a working bundle from `appBaseUrl` (host → domain,
   * full URL → uri, chain id 1, statement "Sign in to Eloquent"). Hosts
   * embedding a different SIWE domain (e.g. running behind a custom CDN
   * host) override the defaults here.
   */
  siweDomain?: string;
  siweStatement?: string;
  siweChainId?: number;
  /** When true, Set-Cookie includes `; Secure`. Defaults to true. */
  secureCookies?: boolean;
  /**
   * When true, exposes `GET /dev-login` and `POST /api/auth/test-login` for
   * Playwright e2e runs. Always false in production. See routes/auth.ts.
   */
  e2eTestMode?: boolean;
  /**
   * When set, the agent + human web surfaces are mounted on the same app via
   * eloquentsurfaces (SPEC §13). Omit to run a headless JSON-only service.
   */
  web?: AccountWebOptions;
  /**
   * Shared pino logger. When omitted, a default logger with
   * `service: "account"` is created. Tests can inject a mock here to assert
   * log emissions. Whatever logger is used is mounted as the root
   * `requestLogger` middleware AND passed to `onError` so every request emits
   * one structured `http_request` line and 500s emit a structured
   * `request_error` line.
   */
  logger?: Logger;
}

/**
 * Adapter: the in-process backend handlers in `createAccountBackend` take
 * `(args)`, but the eloquentsurfaces dispatch contract is `(call, ctx)` where
 * `call.args` is what the surface passed. We bridge by extracting the
 * caller's `specialistId` (set by the bearer middleware on the Hono context,
 * exposed via `ctx.get`/`call.principal`) and merging it into `call.args`.
 *
 * The host owns this glue — surfaces are auth-agnostic.
 */
function wrapForSurfaces(handler: ToolHandler): SurfaceToolHandler {
  return async (call: ToolCall, ctx: RequestContext): Promise<unknown> => {
    const callerId =
      call.principal?.id
      ?? ctx.get<string>("specialistId")
      ?? undefined;
    const args = {
      ...((call.args ?? {}) as Record<string, unknown>),
      ...(callerId ? { specialistId: callerId } : {}),
    };
    return handler(args);
  };
}

function buildSurfaceBackend(handlers: Record<string, ToolHandler>): Backend {
  const wrapped: Record<string, SurfaceToolHandler> = {};
  for (const [name, h] of Object.entries(handlers)) wrapped[name] = wrapForSurfaces(h);
  return { handlers: wrapped };
}

export function createAccountApp(deps: AppDeps): Hono {
  const {
    db,
    stripe,
    stripeWebhookSecret,
    serviceFeeRate,
    internalIpAllowlist,
    internalSecret,
    internalClockSkewSeconds,
    internalTrustProxy,
    x402FacilitatorUrl,
    x402ReceiveAddress,
    x402Network,
    x402Asset,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    siweDomain,
    siweStatement,
    siweChainId,
    secureCookies = true,
    e2eTestMode = false,
  } = deps;

  const log = deps.logger ?? createLogger({ service: "account" });

  const app = new Hono();

  // (1) Logging install — mounted at the very root so it covers EVERY
  // request, including non-surface routes (Auth0 callbacks, Stripe webhooks,
  // health, dev-login, etc.). One call wires both:
  //   - requestLogger middleware (one `http_request` line per request,
  //     level by status, stamps X-Request-Id when the upstream caller did
  //     not propagate one).
  //   - setDefaultSinkLogger, so `surface_activation` events from the
  //     surfaces adapter flow through the same pino instance.
  installHonoLogging(app, log);

  app.onError((err, c) => {
    // Cast `c` through `unknown` to read the surfaces-adapter `requestId`
    // string key (Hono's typed `c.get` is keyed by ContextVariableMap which
    // doesn't include this shared cross-middleware key).
    const requestId = (c as unknown as { get(k: string): unknown }).get("requestId") as
      | string
      | undefined;
    log.error({ err, request_id: requestId }, "request_error");
    return c.json({ error: "Internal server error" }, 500);
  });

  const internalGate = createInternalGate({
    ipAllowlist: internalIpAllowlist,
    secret: internalSecret,
    clockSkewSeconds: internalClockSkewSeconds,
    trustProxy: internalTrustProxy,
    logger: log,
  });
  const requireOwner = createRequireOwner(db);

  // ---- Mount order (SPEC §13.5) -------------------------------------------
  //
  //   0. requestLogger  — root, covers every request (above)
  //   1. onError (above)
  //   2. Health         — public
  //   3. Webhooks       — Stripe signature, no auth
  //   4. Auth routes    — public OAuth login / callback / me / logout
  //   5. Web gate       — guards /, /app, /app/ only (HTML shells)
  //   6. API bearer     — guards /api/specialists/*, /api/keys/*, /api/billing/*,
  //                       /api/deposit
  //   7. API routes     — JSON API + the registered surfaces (single mountAll)
  //
  // The web gate sits between the auth routes and the static handler so an
  // unauthenticated browser request to /app/ is redirected to /api/auth/login
  // before the static handler ever has a chance to serve index.html.

  // (2) Health (public, no auth).
  app.route("/", createHealthRoutes(db));

  // (3) Webhooks (Stripe signature, no bearer auth — mounted before the
  // bearer middleware applies).
  app.route("/", createWebhookRoutes({ db, stripe, stripeWebhookSecret, serviceFeeRate, logger: log }));

  // (4) Auth routes — public so unauthenticated browsers can complete OAuth.
  app.route("/", createAuthRoutes({
    db,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies,
    e2eTestMode,
    logger: log,
  }));

  // (5) Web gate for the HTML shells. The middleware itself filters to the
  // three exact paths (/, /app, /app/) and lets everything else pass through.
  app.use("*", createWebGateMiddleware({ db, auth0Secret }));

  // (6) API auth: accepts Bearer eqk-… (automation) or a sealed session
  // cookie (browser shells, per §13.5). Without auth0Secret only the
  // Bearer path works — the session-cookie branch degrades to 401.
  const authMiddleware = createAuthMiddleware(db, { auth0Secret });
  app.use("/api/specialists/*", authMiddleware);
  app.use("/api/specialists", authMiddleware);
  app.use("/api/keys/*", authMiddleware);
  app.use("/api/keys", authMiddleware);
  app.use("/api/billing/*", authMiddleware);
  app.use("/api/deposit", authMiddleware);
  app.use("/api/balance", authMiddleware);
  app.use("/api/checkout", authMiddleware);

  // (7) API routes (JSON).
  app.route("/", createSpecialistRoutes({ db, internalGate, requireOwner }));
  app.route("/", createKeyRoutes({ db, requireOwner, internalGate }));
  app.route("/", createBillingRoutes({ db, stripe, internalGate, requireOwner }));

  // (7b) Surface-mounted endpoints (SPEC §13). Always on — the x402 deposit
  // surface mounts `POST /api/deposit` regardless of `deps.web`, because its
  // routing contract is part of the §6 JSON API and not the HTML shell. When
  // x402 is unconfigured (empty facilitator or receive address) the handler
  // returns a 503 envelope and the surface renders it.
  // Build the SIWE options bundle once so every wallet_* dispatch sees the
  // same domain/uri/chain id. Default the EIP-4361 domain to the host of
  // `appBaseUrl` — Auth0 callbacks already require these to align.
  const resolvedSiweDomain = siweDomain
    ?? (() => {
      try {
        return appBaseUrl ? new URL(appBaseUrl).host : "localhost";
      } catch {
        return "localhost";
      }
    })();

  const backendHandlers = createAccountBackend({
    db,
    stripe,
    x402FacilitatorUrl,
    x402ReceiveAddress,
    x402Network,
    x402Asset,
    serviceFeeRate,
    appBaseUrl,
    siweOptions: {
      domain: resolvedSiweDomain,
      appBaseUrl: appBaseUrl || "http://localhost",
      statement: siweStatement ?? "Sign in to Eloquent",
      chainId: siweChainId ?? 1,
    },
    logger: log,
  });

  resetSurfaces();
  registerSurface(x402DepositSurface);
  registerSurface(billingBalanceSurface);
  registerSurface(stripeCheckoutSurface);
  // /api/wallet/* routes — NOT bearer-authenticated (the SIWE signature on
  // the request body is the auth, per SPEC §13.5). Note the absence of any
  // `app.use("/api/wallet/*", authMiddleware)` above — that is intentional.
  registerSurface(siweWalletAuthSurface);

  // If the web mount is configured, register its surfaces too — they
  // contribute discovery + the homepage view. The single `mountAll` below
  // covers both sets in one pass so tracing/telemetry stays consistent.
  const webConfig = deps.web
    ? registerAccountWebSurfaces(app, deps.web)
    : undefined;

  mountAll(honoAdapter(app), {
    backend: buildSurfaceBackend(backendHandlers),
    config: webConfig ?? {
      serviceName: "Eloquent Account",
      baseUrl: appBaseUrl,
    },
    telemetry: deps.web?.telemetry ?? defaultSink,
    resolvePrincipal: async (ctx: RequestContext): Promise<Principal> => {
      const id = ctx.get<string>("specialistId");
      return id ? { kind: "agent", id } : { kind: "anonymous" };
    },
  });

  return app;
}
