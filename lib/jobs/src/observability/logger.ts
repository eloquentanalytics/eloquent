import { createLogger as createSharedLogger } from "eloquentsurfaces/logger";
import type { Logger } from "eloquentsurfaces/logger";

export type { Logger };

export interface LoggerOptions {
  level?: string;
  /**
   * Retained for backward compatibility with the previous Axiom-aware
   * factory. Ignored — see decision below.
   */
  axiomDataset?: string;
  /**
   * Retained for backward compatibility with the previous Axiom-aware
   * factory. Ignored — see decision below.
   */
  axiomToken?: string;
  nodeEnv?: string;
}

/**
 * Create the root logger for the complete service.
 *
 * Thin pass-through to `eloquentsurfaces/logger`. Decision 2026-06-07:
 * logging is journald-only (stdout -> Docker journald driver -> systemd
 * journal on the droplet); no remote shipping. Any `axiomDataset` /
 * `axiomToken` fields passed by callers are accepted but ignored so the
 * call sites don't break.
 */
export function createLogger(opts: LoggerOptions = {}): Logger {
  return createSharedLogger({
    service: "complete",
    level: opts.level,
    pretty:
      opts.nodeEnv === undefined ? undefined : opts.nodeEnv !== "production",
  });
}
