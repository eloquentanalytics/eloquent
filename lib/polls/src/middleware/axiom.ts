import type { MiddlewareHandler } from "hono";
import { Axiom } from "@axiomhq/js";
import { config } from "../config.js";

let axiom: Axiom | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;

function getAxiom(): Axiom | null {
  if (axiom) return axiom;
  if (!config.AXIOM_TOKEN) return null;
  axiom = new Axiom({
    token: config.AXIOM_TOKEN,
    onError: (err) => console.error("[axiom] flush error:", err),
  });
  // Auto-flush every 10s so buffered events don't sit indefinitely
  if (!flushTimer) {
    flushTimer = setInterval(() => {
      axiom?.flush().catch(() => {});
    }, 10_000);
    // Don't keep the process alive just for flushing
    if (flushTimer && typeof flushTimer === "object" && "unref" in flushTimer) {
      flushTimer.unref();
    }
  }
  return axiom;
}

/** Hono middleware that sends structured request logs to Axiom. */
export const axiomLogger: MiddlewareHandler = async (c, next) => {
  const client = getAxiom();
  if (!client) {
    await next();
    return;
  }

  const start = Date.now();
  await next();
  const duration = Date.now() - start;

  client.ingest(config.AXIOM_DATASET, [
    {
      _time: new Date().toISOString(),
      source: "server",
      request_id: c.get("requestId") ?? undefined,
      method: c.req.method,
      path: c.req.path,
      route: c.req.routePath,
      status: c.res.status,
      duration_ms: duration,
      user_agent: c.req.header("user-agent"),
      ip: c.req.header("x-forwarded-for") ?? c.req.header("cf-connecting-ip"),
      content_length: c.res.headers.get("content-length"),
    },
  ]);
};

/**
 * Ingest browser-side log events into Axiom.
 * Called by the POST /api/log proxy endpoint.
 */
export function ingestBrowserLogs(events: Array<{
  level: string;
  message: string;
  data?: Record<string, unknown>;
  url?: string;
  timestamp?: string;
}>, meta: { ip?: string; userAgent?: string }): void {
  const client = getAxiom();
  if (!client) return;

  client.ingest(config.AXIOM_DATASET, events.map((e) => ({
    _time: e.timestamp || new Date().toISOString(),
    source: "browser",
    level: e.level,
    message: e.message,
    data: e.data,
    page_url: e.url,
    user_agent: meta.userAgent,
    ip: meta.ip,
  })));
}

/** Flush buffered logs. Call on graceful shutdown. */
export async function flushAxiom(): Promise<void> {
  if (axiom) {
    await axiom.flush();
  }
}
