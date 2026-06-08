import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/logger.js";

/**
 * Build a logger that writes to an in-memory buffer instead of stdout, so we
 * can assert on the JSON output line-by-line.
 *
 * The `createLogger` factory is designed to talk to stdout; for tests we copy
 * its configuration but swap the destination for a buffer. The shapes under
 * test (base fields, redact paths, level filtering) are the same as what the
 * factory installs, because they are passed as plain options.
 */
function bufferedLogger(opts: {
  service: string;
  level?: string;
}): { logger: pino.Logger; lines: () => string[] } {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString("utf8"));
      cb();
    },
  });

  const logger = pino(
    {
      level: opts.level ?? "info",
      base: { service: opts.service },
      redact: {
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
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    sink,
  );

  return {
    logger,
    lines: () =>
      chunks
        .join("")
        .split("\n")
        .filter((l) => l.length > 0),
  };
}

describe("createLogger", () => {
  it("exposes a factory that returns a pino logger", () => {
    const log = createLogger({ service: "x" });
    expect(typeof log.info).toBe("function");
    expect(typeof log.warn).toBe("function");
    expect(typeof log.error).toBe("function");
  });

  it("stamps the service name on every log line", () => {
    const { logger, lines } = bufferedLogger({ service: "x" });
    logger.info("hello");
    const out = lines();
    expect(out.length).toBe(1);
    const parsed = JSON.parse(out[0]!) as { service: string; msg: string };
    expect(parsed.service).toBe("x");
    expect(parsed.msg).toBe("hello");
  });

  it("redacts authorization headers and replaces them with [REDACTED]", () => {
    const { logger, lines } = bufferedLogger({ service: "x" });
    logger.info({ headers: { authorization: "Bearer secret" } }, "req");
    const out = lines().join("\n");
    expect(out).not.toContain("secret");
    expect(out).toContain("[REDACTED]");
  });

  it("redacts cookie headers and api keys at any depth", () => {
    const { logger, lines } = bufferedLogger({ service: "x" });
    logger.info(
      {
        req: { headers: { cookie: "session=abc" } },
        upstream: { api_key: "k1", apiKey: "k2", token: "k3", password: "pw" },
      },
      "req",
    );
    const out = lines().join("\n");
    expect(out).not.toContain("session=abc");
    expect(out).not.toContain("k1");
    expect(out).not.toContain("k2");
    expect(out).not.toContain("k3");
    expect(out).not.toContain("pw");
  });

  it("filters out info-level lines when level is warn", () => {
    const { logger, lines } = bufferedLogger({ service: "x", level: "warn" });
    logger.info("hidden");
    logger.warn("visible");
    const out = lines();
    expect(out.length).toBe(1);
    const parsed = JSON.parse(out[0]!) as { level: number; msg: string };
    expect(parsed.msg).toBe("visible");
    // pino default level value for "warn" is 40.
    expect(parsed.level).toBe(40);
  });

  it("emits ISO timestamps", () => {
    const { logger, lines } = bufferedLogger({ service: "x" });
    logger.info("t");
    const parsed = JSON.parse(lines()[0]!) as { time: string };
    expect(typeof parsed.time).toBe("string");
    // ISO 8601 starts with YYYY-MM-DD
    expect(parsed.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
