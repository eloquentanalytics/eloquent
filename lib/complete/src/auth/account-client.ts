import type { KeyMetadata } from "./store.js";
import { getLogger } from "../observability/log.js";

/**
 * HTTP client for the account service. Used by complete to delegate writes
 * to account-owned tables (api_keys for now; ledger / reservations / etc.
 * later) instead of performing cross-schema writes.
 *
 * Cross-schema READS from account on the hot auth path remain in
 * AccountKeyStore as a documented exception (see db/bootstrap.sql §4 and
 * dev/DATA_MODEL.md). WRITES always flow through this client.
 *
 * Every outbound call emits one structured log line via the singleton pino
 * logger from `observability/log.ts` — `outbound_request` on response
 * (success or HTTP error) and `outbound_request_failed` on network throw.
 * When a Hono `requestId` is threaded through, it stamps `X-Request-Id` on
 * the outbound HTTP request so the complete -> account hop correlates in
 * journald.
 */
export interface AccountClientConfig {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export interface AccountClientCtx {
  requestId?: string;
}

export class AccountClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: AccountClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /**
   * Issue a new service key (account.api_keys row with specialist_id = NULL).
   * Wraps account's `POST /api/keys`.
   */
  async createServiceKey(
    label: string,
    ctx?: AccountClientCtx,
  ): Promise<{ key: string; metadata: KeyMetadata }> {
    const raw = await this.request("POST", "/api/keys", { label }, ctx);
    const body = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const key = typeof body.key === "string" ? body.key : "";
    if (!key) {
      throw new AccountClientError(502, "account POST /api/keys did not return a key");
    }
    return { key, metadata: parseMetadata(body) };
  }

  /**
   * List all service keys (account.api_keys rows with specialist_id IS NULL).
   * Wraps account's `GET /api/keys`.
   */
  async listServiceKeys(ctx?: AccountClientCtx): Promise<KeyMetadata[]> {
    const body = await this.request("GET", "/api/keys", undefined, ctx);
    const rows = Array.isArray(body) ? body : [];
    return rows.map(parseMetadata);
  }

  /**
   * Revoke a service key by ID.
   * Wraps account's `DELETE /api/keys/:keyId` (admin only).
   * Returns null if the key was not found or was already revoked.
   */
  async revokeServiceKey(
    id: string,
    ctx?: AccountClientCtx,
  ): Promise<KeyMetadata | null> {
    try {
      const body = await this.request(
        "DELETE",
        `/api/keys/${encodeURIComponent(id)}`,
        undefined,
        ctx,
      );
      return parseMetadata(body);
    } catch (err) {
      if (err instanceof AccountClientError && err.status === 404) return null;
      throw err;
    }
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    ctx?: AccountClientCtx,
  ): Promise<Record<string, unknown> | unknown[]> {
    const log = getLogger();
    const startedAt = Date.now();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
    if (ctx?.requestId) {
      headers["X-Request-Id"] = ctx.requestId;
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      log.error(
        {
          err,
          direction: "outbound",
          service: "account",
          method,
          path,
          duration_ms: Date.now() - startedAt,
          request_id: ctx?.requestId,
        },
        "outbound_request_failed",
      );
      throw err;
    }

    log.info(
      {
        direction: "outbound",
        service: "account",
        method,
        path,
        status: res.status,
        duration_ms: Date.now() - startedAt,
        request_id: ctx?.requestId,
      },
      "outbound_request",
    );

    if (!res.ok) {
      let detail = "";
      try { detail = await res.text(); } catch { /* ignore */ }
      throw new AccountClientError(res.status, `account ${method} ${path} -> ${res.status} ${detail}`.trim());
    }

    if (res.status === 204) return {};

    return (await res.json()) as Record<string, unknown> | unknown[];
  }
}

export class AccountClientError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "AccountClientError";
  }
}

function parseMetadata(row: unknown): KeyMetadata {
  const r = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  return {
    id: typeof r.id === "string" ? r.id : "",
    specialistId: typeof r.specialist_id === "string" ? r.specialist_id : null,
    label: typeof r.label === "string" ? r.label : "",
    createdAt: toEpochMs(r.created_at),
    lastUsedAt: r.last_used_at != null ? toEpochMs(r.last_used_at) : null,
    revoked: r.revoked_at != null,
  };
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}
