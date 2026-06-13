/**
 * config-env-rename.test.ts — SPEC §6 env-var rename complete→jobs.
 *
 * Covers:
 *   - JOBS_BASE_URL / JOBS_API_KEY / JOBS_SPECIALIST_ID wire the assessor
 *   - Deprecated COMPLETE_BASE_URL / COMPLETE_API_KEY / COMPLETE_SPECIALIST_ID
 *     accepted as fallback when JOBS_* are absent
 *   - Mixed env: JOBS_* takes precedence over COMPLETE_* when both present
 *   - Assessor absent when neither set
 */

import { describe, it, expect, vi, afterEach } from "vitest";

// We test the env-resolution helper in isolation by importing the
// resolveJobsEnv function from service.ts. The tests cover observable
// outcomes (which triple gets used) not implementation internals.
import { resolveJobsEnv } from "../../src/service.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveJobsEnv (SPEC §6 — JOBS_* with COMPLETE_* fallback)", () => {
  it("returns JOBS_* values when all three are set", () => {
    const env = {
      JOBS_BASE_URL: "http://jobs:3000",
      JOBS_API_KEY: "eqk-jobs-key",
      JOBS_SPECIALIST_ID: "spec-jobs-1",
    };
    const result = resolveJobsEnv(env);
    expect(result?.baseUrl).toBe("http://jobs:3000");
    expect(result?.apiKey).toBe("eqk-jobs-key");
    expect(result?.specialistId).toBe("spec-jobs-1");
    expect(result?.deprecated).toBe(false);
  });

  it("returns COMPLETE_* values as fallback when JOBS_* absent", () => {
    const env = {
      COMPLETE_BASE_URL: "http://complete:3000",
      COMPLETE_API_KEY: "eqk-complete-key",
      COMPLETE_SPECIALIST_ID: "spec-complete-1",
    };
    const result = resolveJobsEnv(env);
    expect(result?.baseUrl).toBe("http://complete:3000");
    expect(result?.apiKey).toBe("eqk-complete-key");
    expect(result?.specialistId).toBe("spec-complete-1");
    expect(result?.deprecated).toBe(true);
  });

  it("prefers JOBS_* over COMPLETE_* when both are set", () => {
    const env = {
      JOBS_BASE_URL: "http://jobs:3000",
      JOBS_API_KEY: "eqk-jobs-key",
      JOBS_SPECIALIST_ID: "spec-jobs-1",
      COMPLETE_BASE_URL: "http://complete:3000",
      COMPLETE_API_KEY: "eqk-complete-key",
      COMPLETE_SPECIALIST_ID: "spec-complete-1",
    };
    const result = resolveJobsEnv(env);
    expect(result?.baseUrl).toBe("http://jobs:3000");
    expect(result?.deprecated).toBe(false);
  });

  it("returns null when neither JOBS_* nor COMPLETE_* are set", () => {
    const result = resolveJobsEnv({});
    expect(result).toBeNull();
  });

  it("returns null when only some JOBS_* keys are set (all three required)", () => {
    const result = resolveJobsEnv({
      JOBS_BASE_URL: "http://jobs:3000",
      JOBS_API_KEY: "eqk-jobs-key",
      // JOBS_SPECIALIST_ID missing
    });
    expect(result).toBeNull();
  });

  it("returns null when only some COMPLETE_* fallback keys are set", () => {
    const result = resolveJobsEnv({
      COMPLETE_BASE_URL: "http://complete:3000",
      // COMPLETE_API_KEY and COMPLETE_SPECIALIST_ID missing
    });
    expect(result).toBeNull();
  });
});
