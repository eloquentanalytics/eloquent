/**
 * Connection lifecycle tracker (SPEC §7.2, §8.8, §8.9).
 *
 * Tracks active streaming connections in memory and persists audit
 * records to the connections table.
 */

import type postgres from "postgres";
import type { LogEntry } from "../journal.js";
import type { TailFilters, CompiledFilter } from "./filters.js";

export type Transport = "websocket" | "sse" | "chunked";

export interface ActiveConnection {
  id: string;
  whitelistId: string | null;
  transport: Transport;
  filters: CompiledFilter;
  remoteAddr: string | null;
  userAgent: string | null;
  connectedAt: Date;
  linesSent: number;
  /** Send a log entry to this connection. */
  send: (entry: LogEntry) => void;
  /** Close this connection. */
  close: () => void;
}

export class ConnectionTracker {
  private connections = new Map<string, ActiveConnection>();

  constructor(
    private db: postgres.Sql,
    private maxConnections: number,
  ) {}

  get count(): number {
    return this.connections.size;
  }

  get isFull(): boolean {
    return this.connections.size >= this.maxConnections;
  }

  /** Register a new connection. Persists to DB and adds to in-memory set. */
  async register(conn: Omit<ActiveConnection, "linesSent" | "connectedAt">): Promise<ActiveConnection> {
    const now = new Date();
    const active: ActiveConnection = {
      ...conn,
      connectedAt: now,
      linesSent: 0,
    };

    // Persist to DB
    await this.db`
      INSERT INTO tail.connections (id, whitelist_id, transport, filters, remote_addr, user_agent, connected_at)
      VALUES (${conn.id}, ${conn.whitelistId}, ${conn.transport}, ${JSON.stringify(conn.filters.raw)}, ${conn.remoteAddr}, ${conn.userAgent}, ${now.toISOString()})
    `;

    this.connections.set(conn.id, active);
    return active;
  }

  /** Remove a connection and record disconnection. */
  async disconnect(id: string): Promise<void> {
    const conn = this.connections.get(id);
    if (!conn) return;

    this.connections.delete(id);

    await this.db`
      UPDATE tail.connections
      SET disconnected_at = now(), lines_sent = ${conn.linesSent}
      WHERE id = ${id}
    `.catch(() => {});
  }

  /** Get a connection by ID. */
  get(id: string): ActiveConnection | undefined {
    return this.connections.get(id);
  }

  /** List all active connections. */
  list(): ActiveConnection[] {
    return Array.from(this.connections.values());
  }

  /** Broadcast a log entry to all connections whose filters match. */
  broadcast(entry: LogEntry): void {
    for (const conn of this.connections.values()) {
      if (conn.filters.matches(entry)) {
        conn.linesSent++;
        try {
          conn.send(entry);
        } catch {
          // Connection died — will be cleaned up on next disconnect
        }
      }
    }
  }

  /** Force-disconnect a connection by ID. */
  async forceDisconnect(id: string): Promise<boolean> {
    const conn = this.connections.get(id);
    if (!conn) return false;
    try { conn.close(); } catch { /* ignore */ }
    await this.disconnect(id);
    return true;
  }

  /** Disconnect all connections with a given whitelist ID. */
  async disconnectByWhitelist(whitelistId: string): Promise<number> {
    let count = 0;
    for (const conn of this.connections.values()) {
      if (conn.whitelistId === whitelistId) {
        try { conn.close(); } catch { /* ignore */ }
        await this.disconnect(conn.id);
        count++;
      }
    }
    return count;
  }

  /** Re-evaluate connections against updated whitelist scopes. */
  async reevaluateWhitelist(
    whitelistId: string,
    newScopes: { services: string | string[]; level: string },
    isActive: boolean,
  ): Promise<number> {
    if (!isActive) {
      return this.disconnectByWhitelist(whitelistId);
    }

    // Check if any active connections with this whitelist ID now fall outside scopes
    let terminated = 0;
    for (const conn of this.connections.values()) {
      if (conn.whitelistId !== whitelistId) continue;

      const requestedServices = conn.filters.raw.service;
      if (newScopes.services !== "*" && requestedServices && requestedServices !== "*") {
        const allowed = new Set(
          Array.isArray(newScopes.services) ? newScopes.services : [newScopes.services],
        );
        const requested = Array.isArray(requestedServices)
          ? requestedServices
          : requestedServices.split(",").map((s) => s.trim());
        const outOfScope = requested.some((s) => !allowed.has(s));
        if (outOfScope) {
          try { conn.close(); } catch { /* ignore */ }
          await this.disconnect(conn.id);
          terminated++;
          continue;
        }
      }

      // Check level scope
      const LEVEL_ORDER: Record<string, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, fatal: 5 };
      const connLevel = LEVEL_ORDER[conn.filters.raw.level ?? "info"] ?? 2;
      const scopeLevel = LEVEL_ORDER[newScopes.level] ?? 2;
      if (connLevel < scopeLevel) {
        try { conn.close(); } catch { /* ignore */ }
        await this.disconnect(conn.id);
        terminated++;
        continue;
      }
    }
    return terminated;
  }
}
