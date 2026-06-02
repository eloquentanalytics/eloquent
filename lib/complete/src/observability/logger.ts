import pino from "pino";
import type { Logger, TransportTargetOptions } from "pino";

export interface LoggerOptions {
  level?: string;
  axiomDataset?: string;
  axiomToken?: string;
  nodeEnv?: string;
}

/**
 * Create the root pino logger with appropriate transports.
 *
 * - Development: pino-pretty to stdout
 * - Production: multi-transport with stdout (JSON) + Axiom (if configured)
 */
export function createLogger(opts: LoggerOptions = {}): Logger {
  const level = opts.level ?? "info";
  const nodeEnv = opts.nodeEnv ?? "development";
  const isProduction = nodeEnv === "production";

  const redact = {
    paths: [
      "req.headers.authorization",
      "req.headers['x-api-key']",
      "litellmApiKey",
      "apiKey",
    ],
    censor: "[REDACTED]",
  };

  if (isProduction) {
    const targets: TransportTargetOptions[] = [
      {
        target: "pino/file",
        options: { destination: 1 }, // stdout
        level,
      },
    ];

    if (opts.axiomDataset && opts.axiomToken) {
      targets.push({
        target: "@axiomhq/pino",
        options: {
          dataset: opts.axiomDataset,
          token: opts.axiomToken,
        },
        level,
      });
    }

    return pino({
      level,
      redact,
      transport: { targets },
    });
  }

  // Development: pino-pretty
  return pino({
    level,
    redact,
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
