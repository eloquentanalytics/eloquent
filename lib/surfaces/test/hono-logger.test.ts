import { Hono } from "hono";
import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { requestLogger } from "../src/adapters/hono-logger.js";

/**
 * Build a pino logger that writes to an in-memory sink so we can assert on the
 * JSON lines emitted by the middleware. Uses the same trick as
 * `test/logger.test.ts`.
 */
function bufferedLogger(): { logger: pino.Logger; lines: () => string[] } {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString("utf8"));
      cb();
    },
  });

  const logger = pino(
    {
      level: "info",
      base: { service: "test" },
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

type LogLine = {
  level: number;
  msg: string;
  request_id: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  user_id?: string;
  client_type: string;
  ip: string;
};

describe("requestLogger middleware", () => {
  it("emits exactly one http_request log line for a successful GET", async () => {
    const { logger, lines } = bufferedLogger();
    const app = new Hono();
    app.use("*", requestLogger(logger));
    app.get("/hello", (c) => c.text("ok"));

    // Tiny delay so duration_ms > 0 deterministically.
    app.get("/slow", async (c) => {
      await new Promise((r) => setTimeout(r, 2));
      return c.text("ok");
    });

    const res = await app.request("http://localhost/slow", { method: "GET" });
    expect(res.status).toBe(200);

    const out = lines();
    expect(out.length).toBe(1);
    const parsed = JSON.parse(out[0]!) as LogLine;
    expect(parsed.msg).toBe("http_request");
    expect(parsed.method).toBe("GET");
    expect(parsed.path).toBe("/slow");
    expect(parsed.status).toBe(200);
    expect(parsed.duration_ms).toBeGreaterThan(0);
    // pino default for "info" is 30.
    expect(parsed.level).toBe(30);
  });

  it("reuses an upstream requestId from the Hono context", async () => {
    const { logger, lines } = bufferedLogger();
    const app = new Hono();
    // Upstream middleware that stamps the requestId before requestLogger runs.
    app.use("*", async (c, next) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("requestId", "pre-existing");
      await next();
    });
    app.use("*", requestLogger(logger));
    app.get("/x", (c) => c.text("ok"));

    const res = await app.request("http://localhost/x");
    expect(res.status).toBe(200);
    // The upstream middleware did NOT set X-Request-Id; requestLogger reused
    // the existing id, so it should NOT have stamped a new header either.
    expect(res.headers.get("X-Request-Id")).toBeNull();

    const parsed = JSON.parse(lines()[0]!) as LogLine;
    expect(parsed.request_id).toBe("pre-existing");
  });

  it("generates a requestId and stamps X-Request-Id when none is in context", async () => {
    const { logger, lines } = bufferedLogger();
    const app = new Hono();
    app.use("*", requestLogger(logger));
    app.get("/x", (c) => {
      // requestLogger should have stamped this BEFORE the handler ran.
      const id = (c as unknown as { get(k: string): unknown }).get("requestId") as
        | string
        | undefined;
      return c.json({ id });
    });

    const res = await app.request("http://localhost/x");
    expect(res.status).toBe(200);

    const headerId = res.headers.get("X-Request-Id");
    expect(headerId).toBeTruthy();

    const body = (await res.json()) as { id: string };
    expect(body.id).toBe(headerId);

    const parsed = JSON.parse(lines()[0]!) as LogLine;
    expect(parsed.request_id).toBe(headerId);
  });

  it("logs 4xx responses at warn level and 5xx at error level", async () => {
    const { logger, lines } = bufferedLogger();
    const app = new Hono();
    app.use("*", requestLogger(logger));
    app.get("/missing", (c) => c.text("nope", 404));
    app.get("/boom", (c) => c.text("err", 500));

    const r4 = await app.request("http://localhost/missing");
    expect(r4.status).toBe(404);
    const r5 = await app.request("http://localhost/boom");
    expect(r5.status).toBe(500);

    const out = lines();
    expect(out.length).toBe(2);
    const warn = JSON.parse(out[0]!) as LogLine;
    const error = JSON.parse(out[1]!) as LogLine;
    // pino numeric levels: warn=40, error=50.
    expect(warn.level).toBe(40);
    expect(warn.status).toBe(404);
    expect(error.level).toBe(50);
    expect(error.status).toBe(500);
  });

  it("invokes the userId option and lands its return value in the log", async () => {
    const { logger, lines } = bufferedLogger();
    const app = new Hono();
    app.use(
      "*",
      requestLogger(logger, {
        userId: (c) => `u-${c.req.header("x-test-user") ?? "anon"}`,
      }),
    );
    app.get("/x", (c) => c.text("ok"));

    const res = await app.request("http://localhost/x", {
      headers: { "x-test-user": "42" },
    });
    expect(res.status).toBe(200);

    const parsed = JSON.parse(lines()[0]!) as LogLine;
    expect(parsed.user_id).toBe("u-42");
  });
});
