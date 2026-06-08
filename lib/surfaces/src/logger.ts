import pino from "pino";
import type { Logger as PinoLogger } from "pino";

export interface LoggerOptions {
  /** Service name stamped on every log line as the `service` field. */
  service: string;
  /** Pino log level. Defaults to `process.env.LOG_LEVEL ?? "info"`. */
  level?: string;
  /**
   * Use pino-pretty human-readable output. Defaults to true when
   * `process.env.NODE_ENV !== "production"`.
   */
  pretty?: boolean;
}

export type Logger = PinoLogger;

/**
 * Create a pino logger that writes to stdout.
 *
 * All log destinations route stdout -> Docker journald driver -> systemd
 * journal on the droplet. There is no remote log shipping (no Axiom, no
 * Datadog, no Loki).
 *
 * - Production (pretty=false): JSON lines to stdout, one event per line, with
 *   `service`, `level`, `time`, `msg`, plus any object fields the caller passes.
 * - Dev (pretty=true): pino-pretty formatted human-readable output to stdout.
 */
export function createLogger(opts: LoggerOptions): Logger {
  const level = opts.level ?? process.env.LOG_LEVEL ?? "info";
  const pretty = opts.pretty ?? process.env.NODE_ENV !== "production";

  const redact = {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "headers.authorization",
      "headers.cookie",
      "*.api_key",
      "*.apiKey",
      "*.token",
      "*.password",
    ],
    censor: "[REDACTED]",
  };

  const base = { service: opts.service };

  if (pretty) {
    return pino({
      level,
      base,
      redact,
      timestamp: pino.stdTimeFunctions.isoTime,
      transport: {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "HH:MM:ss",
          ignore: "pid,hostname",
        },
      },
    });
  }

  // Production: JSON lines to stdout.
  return pino({
    level,
    base,
    redact,
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
