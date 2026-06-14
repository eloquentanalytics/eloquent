/**
 * service-crash-recovery.test.ts — wiring test for boot-time crash recovery (SPEC §6.3).
 *
 * Bug (agents D12): crashRecovery is only called from startScheduler, and
 * startScheduler is only called when AGENTS_SCHEDULER_ENABLED=true. So with
 * the scheduler disabled, boot never runs crash recovery — a stale 'running'
 * row is never cleaned up, all future triggers 409.
 *
 * Fix (Rec A): service.createApp calls crashRecovery unconditionally at boot
 * (before returning the app), regardless of AGENTS_SCHEDULER_ENABLED.
 * startScheduler no longer calls it.
 *
 * This test drives the REAL service.createApp (the wiring under repair) with
 * AGENTS_SCHEDULER_ENABLED=false and asserts:
 *   (a) crashRecovery WAS called (boot recovery is unconditional)
 *   (b) startScheduler was NOT called (scheduler is correctly suppressed)
 *
 * The test uses approach (a) from the bug spec: vi.mock("../src/lib/scheduler.js")
 * to spy on the REAL module's exports, plus vi.mock("postgres") and
 * vi.mock("../src/schema.js") to avoid any real network / DB calls.
 *
 * RED before the fix (current source): crashRecovery is never called when the
 * scheduler is disabled, so the assertion (a) fails.
 * GREEN after the fix: createApp calls crashRecovery at boot unconditionally.
 */

import { describe, it, expect, vi, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Module mocks — hoisted by vitest before any imports
// ---------------------------------------------------------------------------

// Mock postgres so createApp never opens a real connection.
// Returns a tagged-template function that resolves to [] for every query.
vi.mock("postgres", () => {
  const fakeSql = Object.assign(
    function (strings: TemplateStringsArray, ..._values: unknown[]) {
      void strings; // suppress unused warning
      return Promise.resolve([]);
    },
    { end: () => Promise.resolve() },
  );
  // postgres(url) is called as a constructor — return the same fakeSql
  return { default: () => fakeSql };
});

// Mock ensureSchema so the boot sequence does not run DDL against the fake sql.
vi.mock("../src/schema.js", () => ({
  ensureSchema: vi.fn().mockResolvedValue(undefined),
}));

// Mock sandbox so createSandboxExecutor never loads QuickJS WASM.
vi.mock("../src/lib/sandbox.js", () => ({
  createSandboxExecutor: vi.fn().mockReturnValue({
    execute: vi.fn().mockResolvedValue({
      result: null,
      error: null,
      consoleLog: [],
      durationMs: 0,
    }),
  }),
}));

// Mock the web mount so missing build artifacts don't cause errors.
vi.mock("../src/web/mount.js", () => ({
  mountAgentsWeb: vi.fn(),
}));

// Mock the scheduler module to spy on crashRecovery and startScheduler.
// We keep the real MutexSet (needed by service.ts) but replace the
// functions with spies so we can assert who was called.
vi.mock("../src/lib/scheduler.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/scheduler.js")>();
  return {
    ...original,
    crashRecovery: vi.fn().mockResolvedValue(undefined),
    startScheduler: vi.fn().mockReturnValue(() => {}),
  };
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("service.createApp — boot-time crash recovery wiring (SPEC §6.3)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("calls crashRecovery unconditionally when AGENTS_SCHEDULER_ENABLED=false (D12 fix)", async () => {
    // Dynamically import the mocked scheduler module to get the spy references.
    // Must happen after vi.mock calls are applied.
    const schedulerMod = await import("../src/lib/scheduler.js");
    const crashRecoverySpy = vi.mocked(schedulerMod.crashRecovery);
    const startSchedulerSpy = vi.mocked(schedulerMod.startScheduler);

    // Import the real service module.
    const { default: service } = await import("../src/service.js");

    // Build a minimal env with the scheduler explicitly disabled.
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: "postgresql://agents:smsbot@localhost:5432/dial",
      ACCOUNT_BASE_URL: "http://account.test:4000",
      ACCOUNT_API_KEY: "eqk-test-account-key",
      ELOQUENT_API_KEY: "eqk-master-key",
      AUTH0_DOMAIN: "agents-test.auth0.com",
      AUTH0_CLIENT_ID: "agents-test-client",
      AUTH0_CLIENT_SECRET: "agents-test-client-secret",
      AUTH0_SECRET: "agents-test-seal-secret-0123456789abcdef0123456789abcdef",
      // Scheduler DISABLED — this is the case the bug affects.
      AGENTS_SCHEDULER_ENABLED: "false",
      NODE_ENV: "test",
    };

    // Call the REAL createApp. This exercises the real wiring.
    await service.createApp(env);

    // (a) crashRecovery MUST have been called — boot recovery is unconditional
    //     per SPEC §6.3 ("on process boot, the service ...").
    //     Before the fix: this assertion FAILS (crashRecovery is never called
    //     when the scheduler is disabled).
    //     After the fix: this assertion PASSES.
    expect(crashRecoverySpy).toHaveBeenCalledTimes(1);

    // (b) startScheduler must NOT have been called — the scheduler is disabled.
    expect(startSchedulerSpy).not.toHaveBeenCalled();
  });

  it("calls both crashRecovery and startScheduler when AGENTS_SCHEDULER_ENABLED=true", async () => {
    const schedulerMod = await import("../src/lib/scheduler.js");
    const crashRecoverySpy = vi.mocked(schedulerMod.crashRecovery);
    const startSchedulerSpy = vi.mocked(schedulerMod.startScheduler);

    const { default: service } = await import("../src/service.js");

    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: "postgresql://agents:smsbot@localhost:5432/dial",
      ACCOUNT_BASE_URL: "http://account.test:4000",
      ACCOUNT_API_KEY: "eqk-test-account-key",
      ELOQUENT_API_KEY: "eqk-master-key",
      AUTH0_DOMAIN: "agents-test.auth0.com",
      AUTH0_CLIENT_ID: "agents-test-client",
      AUTH0_CLIENT_SECRET: "agents-test-client-secret",
      AUTH0_SECRET: "agents-test-seal-secret-0123456789abcdef0123456789abcdef",
      // Scheduler ENABLED — both recovery and scheduler must run.
      AGENTS_SCHEDULER_ENABLED: "true",
      NODE_ENV: "test",
    };

    await service.createApp(env);

    // crashRecovery must still be called (unconditional boot recovery).
    // After the fix, createApp owns it — startScheduler no longer calls it.
    expect(crashRecoverySpy).toHaveBeenCalledTimes(1);

    // startScheduler is called because the scheduler is enabled.
    expect(startSchedulerSpy).toHaveBeenCalledTimes(1);
  });
});
