import { Hono } from "hono";
import { ingestBrowserLogs } from "../middleware/axiom.js";

const log = new Hono();

/**
 * POST /api/log — Browser log proxy.
 * Accepts an array of log events from the browser and forwards them to Axiom.
 * No auth required (logs are anonymous). Rate-limited by global middleware.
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

  ingestBrowserLogs(capped, {
    ip: c.req.header("x-forwarded-for") ?? c.req.header("cf-connecting-ip"),
    userAgent: c.req.header("user-agent"),
  });

  return c.json({ ok: true });
});

export { log };
