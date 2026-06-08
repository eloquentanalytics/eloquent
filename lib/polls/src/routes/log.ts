import { Hono } from "hono";
import { log as serverLog } from "../lib/logger.js";

const log = new Hono();

/**
 * POST /api/log — Browser log ingest.
 *
 * Accepts an array of log events from the browser and writes them through the
 * shared pino logger so they land in the same journald stream as server-side
 * `http_request` lines. No auth required (logs are anonymous). Rate-limited by
 * global middleware. Response contract is unchanged from the previous Axiom
 * implementation: `{ ok: true }` on success, `{ ok: false }` + 400 on empty.
 */
log.post("/api/log", async (c) => {
  const body = await c.req.json<{
    events?: Array<{
      level: string;
      message: string;
      data?: Record<string, unknown>;
      url?: string;
      timestamp?: string;
    }>;
  }>();

  const events = body.events;
  if (!Array.isArray(events) || events.length === 0) {
    return c.json({ ok: false }, 400);
  }

  // Cap at 20 events per request to prevent abuse
  const capped = events.slice(0, 20);

  const ip = c.req.header("x-forwarded-for") ?? c.req.header("cf-connecting-ip");
  const userAgent = c.req.header("user-agent");

  for (const e of capped) {
    serverLog.info(
      {
        source: "browser",
        level: e.level,
        message: e.message,
        data: e.data,
        page_url: e.url,
        client_timestamp: e.timestamp,
        user_agent: userAgent,
        ip,
      },
      "browser_event",
    );
  }

  return c.json({ ok: true });
});

export { log };
