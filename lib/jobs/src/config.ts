/**
 * Boot-time config defaults — spec/SPEC.md §5.1 env-var table.
 *
 * Extracted here (rather than inline in main.ts) so unit tests can import and
 * pin the defaults without pulling in main.ts's side-effecting startup code.
 */

/** §5.1 `JOB_WAIT_BUDGET_MS` — sync facade long-poll budget (ms). */
export const DEFAULT_WAIT_BUDGET_MS = parseInt(
  process.env.WAIT_BUDGET_MS ?? "45000",
  10,
);

/** §5.1 `JOB_WAIT_POLL_INTERVAL_MS` — poll cadence inside waitForTerminal (ms). */
export const DEFAULT_POLL_INTERVAL_MS = parseInt(
  process.env.POLL_INTERVAL_MS ?? "250",
  10,
);

/** §5.1 `JOB_DEADLINE_MS` — per-job overall deadline (ms). */
export const DEFAULT_JOB_DEADLINE_MS = parseInt(
  process.env.JOB_DEADLINE_MS ?? "600000",
  10,
);
