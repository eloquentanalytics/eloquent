import { describe, it, expect } from "vitest";
import { assertRuntimeSecurity } from "../../src/lib/runtime-security.js";

describe("runtime-security", () => {
  it("throws when E2E_TEST_MODE is set in staging", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "staging",
        e2eTestMode: true,
      }),
    ).toThrow(/outside development or test/);
  });

  it("throws when E2E_TEST_MODE is set in production", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "production",
        e2eTestMode: true,
      }),
    ).toThrow(/production/);
  });

  it("allows E2E_TEST_MODE when NODE_ENV is test", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "test",
        e2eTestMode: true,
      }),
    ).not.toThrow();
  });

  it("allows normal production startup without E2E_TEST_MODE", () => {
    expect(() =>
      assertRuntimeSecurity({
        NODE_ENV: "production",
        e2eTestMode: false,
      }),
    ).not.toThrow();
  });
});
