/**
 * ServiceModule for the tail service (SPEC §1, §10).
 *
 * Validates env, creates DB, runs schema, starts journald reader,
 * creates app, mounts web surfaces.
 */

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { ensureSchema } from "./schema.js";
import { createTailApp } from "./app.js";
import { createJournalReader, LogRingBuffer } from "./journal.js";

export interface ServiceModule {
  name: "tail";
  createApp(env: NodeJS.ProcessEnv): Promise<{
    app: Hono;
    injectWebSocket: (server: any) => void;
  }>;
}

const service: ServiceModule = {
  name: "tail" as const,

  async createApp(env: NodeJS.ProcessEnv) {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");

    const eloquentApiKey = env.ELOQUENT_API_KEY;
    if (!eloquentApiKey) throw new Error("Missing ELOQUENT_API_KEY");

    const appBaseUrl = env.APP_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const nodeEnv = env.NODE_ENV ?? "development";

    const bufferLines = parseInt(env.TAIL_BUFFER_LINES ?? "1000", 10);
    const keepaliveMs = parseInt(env.TAIL_KEEPALIVE_MS ?? "15000", 10);
    const maxConnections = parseInt(env.TAIL_MAX_CONNECTIONS ?? "20", 10);
    const journalPath = env.JOURNAL_PATH || undefined;
    const ownerSubject = env.TAIL_OWNER_SUBJECT || undefined;

    // Auth0 OIDC config — empty strings are tolerated at construct time so
    // local dev / tests can boot without Auth0 wired, but a real login
    // attempt will 401 at the JWKS fetch.
    const auth0Domain = env.AUTH0_DOMAIN ?? "";
    const auth0ClientId = env.TAIL_AUTH0_CLIENT_ID ?? "";
    const auth0ClientSecret = env.TAIL_AUTH0_CLIENT_SECRET ?? "";
    const auth0Secret = env.AUTH0_SECRET ?? "";
    const ownerEmail = env.TAIL_OWNER_EMAIL || undefined;
    const secureCookies = nodeEnv === "production";

    const sql = postgres(databaseUrl);

    await ensureSchema(sql);

    // Ring buffer for SSE cursor replay
    const ringBuffer = new LogRingBuffer(bufferLines);

    // Start journald reader
    let journalReader = null;
    try {
      journalReader = createJournalReader({
        journalPath,
        onEntry(entry) {
          ringBuffer.push(entry);
          // Connections broadcast is wired up after app creation
          broadcastEntry?.(entry);
        },
        onError(err) {
          console.error(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: "error",
              service: "tail",
              msg: "journald reader error",
              error: err.message,
            }),
          );
        },
        onClose(code) {
          console.warn(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: "warn",
              service: "tail",
              msg: "journald reader exited",
              code,
            }),
          );
        },
        onRestart(attempt, delayMs) {
          console.warn(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: "warn",
              service: "tail",
              msg: "journald reader restarting",
              attempt,
              delay_ms: delayMs,
            }),
          );
        },
      });
    } catch (err) {
      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: "warn",
          service: "tail",
          msg: "journald reader not available (dev mode?)",
          error: (err as Error).message,
        }),
      );
    }

    const { app, connections, injectWebSocket } = createTailApp({
      db: sql,
      eloquentApiKey,
      appBaseUrl,
      nodeEnv,
      journalReader,
      ringBuffer,
      keepaliveMs,
      maxConnections,
      ownerSubject,
      auth0Domain,
      auth0ClientId,
      auth0ClientSecret,
      auth0Secret,
      secureCookies,
      ownerEmail,
    });

    // Wire broadcast from journal reader to connection tracker
    let broadcastEntry: ((entry: any) => void) | null = (entry) => {
      connections.broadcast(entry);
    };

    // Mount web surfaces if built distributions exist
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
    try {
      const { mountTailWeb } = await import("./web/mount.js");
      mountTailWeb(app, {
        baseUrl: appBaseUrl,
        serviceName: "Eloquent Tail",
        distributionDirs: {
          agent: join(webRoot, "agent"),
        },
        humanWebDir: join(webRoot, "human"),
      });
    } catch {
      console.warn("tail: web surfaces not mounted (distributions not found)");
    }

    // Attach cleanup to process signals
    const cleanup = () => {
      journalReader?.stop();
      broadcastEntry = null;
      sql.end().catch(() => {});
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    return { app, injectWebSocket };
  },
};

export default service;
