import { describe, it, expect } from "vitest";
import { assertRuntimeSecurity } from "../../src/lib/runtime-security.js";

describe("runtime-security", () => {
  it("throws when E2E_TEST_MODE is set in staging", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "staging",
        e2eTestMode: true,
        STRIPE_SECRET_KEY: "sk_test_fake",
      }),
    ).toThrow(/outside development or test/);
  });

  it("throws when E2E_TEST_MODE is set in production", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "production",
        e2eTestMode: true,
        STRIPE_SECRET_KEY: "sk_live_fake",
      }),
    ).toThrow(/production/);
  });

  it("allows E2E_TEST_MODE when NODE_ENV is test", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "test",
        e2eTestMode: true,
        STRIPE_SECRET_KEY: "sk_test_fake",
      }),
    ).not.toThrow();
  });

  it("throws when live Stripe key is used outside production", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "development",
        e2eTestMode: false,
        STRIPE_SECRET_KEY: "sk_live_abc",
      }),
    ).toThrow(/Live Stripe key/);
  });

  it("allows live Stripe key in production", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "production",
        e2eTestMode: false,
        STRIPE_SECRET_KEY: "sk_live_abc",
      }),
    ).not.toThrow();
  });
});
