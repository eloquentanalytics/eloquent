/**
 * Fail fast on dangerous environment combinations. Call from process entry (e.g. main()).
 * Vitest uses NODE_ENV=test — E2E_TEST_MODE is allowed there for integration tests.
 */
export function assertRuntimeSecurity(cfg: {
  NODE_ENV: string;
  e2eTestMode: boolean;
  STRIPE_SECRET_KEY: string;
}): void {
  const env = cfg.NODE_ENV;
  if (env === "production" && cfg.e2eTestMode) {
    throw new Error("E2E_TEST_MODE must not be enabled in production");
  }
  const e2eAllowed = env === "development" || env === "test";
  if (cfg.e2eTestMode && !e2eAllowed) {
    throw new Error("E2E_TEST_MODE must not be enabled outside development or test environments");
  }
  if (env !== "production" && cfg.STRIPE_SECRET_KEY.startsWith("sk_live_")) {
    throw new Error("Live Stripe key detected in non-production environment");
  }
}
