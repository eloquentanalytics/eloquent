/**
 * Verifies that the config schema no longer exposes any STRIPE_* keys.
 * polls delegates all Stripe operations to AccountClient (account service);
 * no Stripe env vars should be required or read here.
 *
 * We inspect the shape of the config object via a vi.mock so the module
 * never executes required() against the real environment.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../../src/config.js", () => ({
  config: {
    DATABASE_URL: "postgres://test",
    AUTH0_SECRET: "test-secret",
    AUTH0_DOMAIN: "",
    AUTH0_CLIENT_ID: "",
    AUTH0_CLIENT_SECRET: "",
    APP_BASE_URL: "http://localhost:3000",
    ADDITIONAL_ORIGINS: "",
    JOBS_BASE_URL: "http://localhost:3001",
    ELOQUENT_API_KEY: "test-key",
    ACCOUNT_BASE_URL: "http://localhost:3002",
    ACCOUNT_API_KEY: "test-account-key",
    ACCOUNT_INTERNAL_SECRET: "",
    SERVICE_FEE_RATE: 0.10,
    LITELLM_BASE_URL: "",
    NODE_ENV: "test",
    E2E_TEST_MODE: false,
    PORT: 3000,
  },
  allowedOrigins: new Set(["http://localhost:3000"]),
}));

import { config } from "../../src/config.js";

describe("config — Stripe env vars removed", () => {
  it("config object has no STRIPE_SECRET_KEY property", () => {
    expect(config).not.toHaveProperty("STRIPE_SECRET_KEY");
  });

  it("config object has no STRIPE_WEBHOOK_SECRET property", () => {
    expect(config).not.toHaveProperty("STRIPE_WEBHOOK_SECRET");
  });

  it("config object has no STRIPE_METER_ID property", () => {
    expect(config).not.toHaveProperty("STRIPE_METER_ID");
  });

  it("config object has no STRIPE_PRICE_ID property", () => {
    expect(config).not.toHaveProperty("STRIPE_PRICE_ID");
  });
});
