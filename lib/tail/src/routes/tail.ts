/**
 * Streaming endpoint: GET /api/tail (SPEC §3).
 *
 * Transport selection:
 *   - Upgrade: websocket → WebSocket (bidirectional, mid-stream filter updates)
 *   - Accept: text/event-stream → SSE (cursor-based replay via Last-Event-ID)
 *   - Default → HTTP chunked NDJSON
 */

import { Hono, type MiddlewareHandler } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";
import { createLogger } from "eloquentsurfaces";
import type postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { LogEntry, LogRingBuffer } from "../journal.js";
import type { ConnectionTracker, Transport } from "../lib/connections.js";
import {
  compileFilters,
  parseFiltersFromQuery,
  enforceScopes,
  type TailFilters,
} from "../lib/filters.js";
import type { TailAuth } from "../middleware/auth.js";

// Structured logger for audit-write failures (journald-bound JSON to stdout),
// consistent with the pino logger used in app.ts / service.ts.
const log = createLogger({ service: "tail" });

interface TailEndpointDeps {
  db: postgres.Sql;
  connections: ConnectionTracker;
  ringBuffer: LogRingBuffer;
  keepaliveMs: number;
  maxConnections: number;
  /**
   * Auth middleware. Must be mounted on THIS sub-app, not just the parent,
   * because @hono/node-ws dispatches WebSocket upgrades through the Hono
   * instance it was constructed with (the sub-app) — parent middleware
   * doesn't run on that path. Without this, c.get("tailAuth") is undefined
   * inside the WS handler and reading auth.scopes throws.
   */
  auth: MiddlewareHandler;
}

export function createTailEndpoint(deps: TailEndpointDeps) {
  const { connections, ringBuffer, keepaliveMs, maxConnections, auth } = deps;

  const app = new Hono();
  app.use("/api/tail", auth);
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

  // GET /api/tail — streaming endpoint
  app.get(
    "/api/tail",
    upgradeWebSocket((c) => {
      // This handler is only called for WebSocket upgrades
      const auth = c.get("tailAuth") as TailAuth;
      const query = c.req.query();
      const filters = parseFiltersFromQuery(query);

      // Enforce scopes
      const scopeCheck = enforceScopes(filters, auth.scopes);
      if (!scopeCheck.allowed) {
        // Can't return HTTP error from WS handler, close immediately
        return {
          onOpen(_evt, ws) {
            ws.close(4003, scopeCheck.allowed ? "" : (scopeCheck as { reason: string }).reason);
          },
          onMessage() {},
          onClose() {},
        };
      }

      let compiled = compileFilters(filters);
      const connId = randomUUID();

      return {
        onOpen(_evt, ws) {
          if (connections.isFull) {
            ws.close(4029, "Too many connections");
            return;
          }

          const send = (entry: LogEntry) => {
            try {
              ws.send(JSON.stringify(entry));
            } catch { /* connection dead */ }
          };

          const close = () => {
            try { ws.close(); } catch { /* ignore */ }
          };

          connections.register({
            id: connId,
            whitelistId: auth.whitelistId,
            transport: "websocket" as Transport,
            filters: compiled,
            remoteAddr: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? null,
            userAgent: c.req.header("user-agent") ?? null,
            send,
            close,
          }).catch((err: unknown) => {
            log.warn({ err, connId, transport: "websocket" }, "tail_audit_insert_failed_closing");
            close();
          });
        },

        onMessage(evt, ws) {
          try {
            const msg = JSON.parse(typeof evt.data === "string" ? evt.data : evt.data.toString());

            if (msg.type === "ping") {
              ws.send(JSON.stringify({ type: "pong" }));
              return;
            }

            if (msg.type === "filter") {
              // Mid-stream filter update (SPEC §4.3)
              const newFilters: TailFilters = {};
              if (msg.service !== undefined) newFilters.service = msg.service;
              if (msg.level !== undefined) newFilters.level = msg.level;
              if (msg.pattern !== undefined) newFilters.pattern = msg.pattern;
              if (msg.regex !== undefined) newFilters.regex = msg.regex;
              if (msg.field !== undefined) newFilters.field = msg.field;

              // Enforce scopes on new filters
              const check = enforceScopes(newFilters, auth.scopes);
              if (!check.allowed) {
                ws.send(JSON.stringify({
                  type: "error",
                  message: (check as { reason: string }).reason,
                }));
                return;
              }

              compiled = compileFilters(newFilters);

              // Update the connection's filter
              const conn = connections.get(connId);
              if (conn) {
                conn.filters = compiled;
              }

              ws.send(JSON.stringify({
                type: "filter_ack",
                filters: newFilters,
              }));
              return;
            }
          } catch {
            // Ignore malformed messages
          }
        },

        onClose() {
          connections.disconnect(connId).catch(() => {});
        },
      };
    }),
  );

  // Non-WebSocket handler for SSE and chunked NDJSON
  app.get("/api/tail", async (c) => {
    const auth = c.get("tailAuth") as TailAuth;
    const query = c.req.query();
    const filters = parseFiltersFromQuery(query);

    // Enforce scopes
    const scopeCheck = enforceScopes(filters, auth.scopes);
    if (!scopeCheck.allowed) {
      return c.json({ error: (scopeCheck as { reason: string }).reason }, 403);
    }

    if (connections.isFull) {
      return c.json({ error: "Too many connections" }, 429);
    }

    const compiled = compileFilters(filters);
    const connId = randomUUID();
    const accept = c.req.header("accept") ?? "";
    const isSSE = accept.includes("text/event-stream");

    if (isSSE) {
      // SSE transport (SPEC §3.3)
      return streamSSE(c, connId, auth, compiled, connections, ringBuffer, keepaliveMs);
    }

    // HTTP chunked NDJSON (SPEC §3.4)
    return streamChunked(c, connId, auth, compiled, connections, keepaliveMs);
  });

  return { app, injectWebSocket };
}

/** SSE transport with cursor-based replay via Last-Event-ID */
function streamSSE(
  c: any,
  connId: string,
  auth: TailAuth,
  compiled: ReturnType<typeof compileFilters>,
  connections: ConnectionTracker,
  ringBuffer: LogRingBuffer,
  keepaliveMs: number,
) {
  const lastEventId = c.req.header("last-event-id");

  return c.body(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();

        const send = (entry: LogEntry) => {
          try {
            const data = JSON.stringify(entry);
            controller.enqueue(encoder.encode(`id: ${entry.cursor}\nevent: log\ndata: ${data}\n\n`));
          } catch { /* stream closed */ }
        };

        const close = () => {
          try { controller.close(); } catch { /* ignore */ }
        };

        // Replay from cursor if provided
        if (lastEventId) {
          const replayed = ringBuffer.since(lastEventId);
          for (const entry of replayed) {
            if (compiled.matches(entry)) {
              send(entry);
            }
          }
        }

        // Register connection
        let keepalive: ReturnType<typeof setInterval>;
        connections.register({
          id: connId,
          whitelistId: auth.whitelistId,
          transport: "sse",
          filters: compiled,
          remoteAddr: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? null,
          userAgent: c.req.header("user-agent") ?? null,
          send,
          close,
        }).catch((err: unknown) => {
          log.warn({ err, connId, transport: "sse" }, "tail_audit_insert_failed_closing");
          clearInterval(keepalive);
          close();
        });

        // Keepalive comments
        keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(":keepalive\n\n"));
          } catch {
            clearInterval(keepalive);
          }
        }, keepaliveMs);

        // Cleanup when stream aborted
        c.req.raw.signal?.addEventListener("abort", () => {
          clearInterval(keepalive);
          connections.disconnect(connId).catch(() => {});
        });
      },
    }),
    {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      },
    },
  );
}

/** HTTP chunked NDJSON transport */
function streamChunked(
  c: any,
  connId: string,
  auth: TailAuth,
  compiled: ReturnType<typeof compileFilters>,
  connections: ConnectionTracker,
  keepaliveMs: number,
) {
  return c.body(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();

        const send = (entry: LogEntry) => {
          try {
            controller.enqueue(encoder.encode(JSON.stringify(entry) + "\n"));
          } catch { /* stream closed */ }
        };

        const close = () => {
          try { controller.close(); } catch { /* ignore */ }
        };

        // Register connection
        let keepalive: ReturnType<typeof setInterval>;
        connections.register({
          id: connId,
          whitelistId: auth.whitelistId,
          transport: "chunked",
          filters: compiled,
          remoteAddr: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? null,
          userAgent: c.req.header("user-agent") ?? null,
          send,
          close,
        }).catch((err: unknown) => {
          log.warn({ err, connId, transport: "chunked" }, "tail_audit_insert_failed_closing");
          clearInterval(keepalive);
          close();
        });

        // Keepalive newlines
        keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode("\n"));
          } catch {
            clearInterval(keepalive);
          }
        }, keepaliveMs);

        // Cleanup when stream aborted
        c.req.raw.signal?.addEventListener("abort", () => {
          clearInterval(keepalive);
          connections.disconnect(connId).catch(() => {});
        });
      },
    }),
    {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Transfer-Encoding": "chunked",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      },
    },
  );
}
