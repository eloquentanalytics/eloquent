/**
 * Thin wrapper around `croner` for cron expression validation
 * and next-tick computation (SPEC §6.1).
 */

import { Cron } from "croner";

/**
 * Validate a five-field cron expression.
 * Returns null if valid, or an error message string if invalid.
 */
export function validateCron(expression: string): string | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    return "Invalid cron expression: must be five fields";
  }
  try {
    new Cron(expression, { timezone: "UTC" });
    return null;
  } catch (err) {
    return `Invalid cron expression: ${(err as Error).message}`;
  }
}

/**
 * Compute the next run time for a cron expression.
 */
export function computeNextRun(
  expression: string,
  timezone: string = "UTC",
  from: Date = new Date(),
): Date | null {
  try {
    const job = new Cron(expression, { timezone });
    const next = job.nextRun(from);
    return next;
  } catch {
    return null;
  }
}

/**
 * Validate an IANA timezone string.
 * Returns true if valid, false otherwise.
 */
export function validateTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
