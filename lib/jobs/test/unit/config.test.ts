/**
 * Pins the default fallback values for the three timing env-vars against the
 * spec/SPEC.md §5.1 table.  These assertions go RED if the code literal drifts
 * from the spec again.
 *
 * We import the config module with the env-vars absent (the vitest runner does
 * not source .env.local) so we exercise the pure ?? fallback path.
 */
import { describe, it, expect, beforeEach } from "vitest";

describe("config defaults (SPEC.md §5.1)", () => {
  // Ensure none of the timing vars are set in the test environment.
  beforeEach(() => {
    delete process.env.WAIT_BUDGET_MS;
    delete process.env.POLL_INTERVAL_MS;
    delete process.env.JOB_DEADLINE_MS;
  });

  it("WAIT_BUDGET_MS falls back to 45 000 ms (§5.1 JOB_WAIT_BUDGET_MS)", async () => {
    const { DEFAULT_WAIT_BUDGET_MS } = await import("../../src/config.js");
    expect(DEFAULT_WAIT_BUDGET_MS).toBe(45_000);
  });

  it("POLL_INTERVAL_MS falls back to 250 ms (§5.1 JOB_WAIT_POLL_INTERVAL_MS)", async () => {
    const { DEFAULT_POLL_INTERVAL_MS } = await import("../../src/config.js");
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(250);
  });

  it("JOB_DEADLINE_MS falls back to 600 000 ms (§5.1 JOB_DEADLINE_MS)", async () => {
    const { DEFAULT_JOB_DEADLINE_MS } = await import("../../src/config.js");
    expect(DEFAULT_JOB_DEADLINE_MS).toBe(600_000);
  });
});
