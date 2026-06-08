/**
 * Lazily-initialized singleton accessor for complete's pino logger.
 *
 * `main.ts` instantiates the root logger with NODE_ENV-aware options and
 * then calls `setLogger(logger)` so the rest of the codebase can `import
 * { getLogger } from "./observability/log.js"` without having the root
 * logger threaded through every constructor.
 *
 * Falls back to a default `createLogger({})` if a caller imports before
 * `main.ts` finishes wiring — this keeps unit tests that exercise
 * sub-modules in isolation working out of the box. Tests that need to
 * assert on log output can call `setLogger(testLogger)` directly.
 */
import { createLogger } from "./logger.js";
import type { Logger } from "./logger.js";

let instance: Logger | undefined;

export function getLogger(): Logger {
  if (!instance) {
    instance = createLogger({});
  }
  return instance;
}

export function setLogger(logger: Logger): void {
  instance = logger;
}
