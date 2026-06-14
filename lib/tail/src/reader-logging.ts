/**
 * Pure factory for journald-reader lifecycle log handlers (SPEC §SS2.6).
 *
 * Extracted so tests can inject a spy logger and assert the exact structured
 * fields without spawning a real journal process.
 */

import type { Logger } from "eloquentsurfaces";

export function makeReaderLogHandlers(log: Logger): {
  onError: (err: Error) => void;
  onClose: (code: number | null) => void;
  onRestart: (attempt: number, delayMs: number) => void;
} {
  return {
    onError: (err) => log.error({ error: err.message }, "journald reader error"),
    onClose: (code) => log.warn({ code }, "journald reader exited"),
    onRestart: (attempt, delayMs) =>
      log.warn({ attempt, delay_ms: delayMs }, "journald reader restarting"),
  };
}
