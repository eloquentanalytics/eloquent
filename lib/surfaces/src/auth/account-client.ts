/**
 * §6 AccountClient — the only write path (decision 0001).
 *
 * Gated endpoints carry two layers: `Authorization: Bearer <apiKey>` AND the
 * `X-Account-Internal-Auth` HMAC (byte-exact to account's internal-gate.ts).
 * Bearer-only endpoints carry just the bearer. `X-Request-Id` rides every
 * call (generated when not provided). Errors throw `AccountClientError`; no
 * retries in v1.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { nanoid } from "nanoid";
import type { Logger } from "../logger.js";

export class AccountClientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AccountClientError";
  }
}

export interface AccountClientOptions {
  /** http://account:3000 in-network. */
  baseUrl: string;
  /** ACCOUNT_API_KEY — bearer layer. */
  apiKey: string;
  /** ACCOUNT_INTERNAL_SECRET — HMAC layer. Gated methods refuse without it. */
  internalSecret?: string;
  /** default 60_000. */
  touchDebounceMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

export interface CallCtx {
  requestId?: string;
}

// ---- request/response shapes (follow account's route schemas) -------------

export interface ProvisionSpecialistInput {
  label: string;
  email: string;
  creditCents?: number;
}
export interface CreateSpecialistInput {
  email: string;
  auth0UserId: string;
}
export interface AgentSpecialistInput {
  ownerId: string;
  label?: string;
  expiresInSeconds?: number;
}
export interface MeterInput {
  specialistId: string;
  costMills: number;
  identifier: string;
  metadata?: Record<string, unknown>;
}
export interface CreditInput {
  specialistId: string;
  amountCents: number;
  idempotencyKey: string;
  category?: string;
  source?: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}
export interface EnsureCustomerInput {
  specialistId: string;
  email: string;
}
export interface HoldInput {
  specialistId: string;
  costMills: number;
  identifier: string;
  ttlSeconds?: number;
}
export interface SettleInput {
  identifier: string;
  finalCostMills?: number;
  metadata?: Record<string, unknown>;
}

type Json = Record<string, unknown>;

function noopLogger(): Logger {
  const noop = () => {};
  const stub = {
    info: noop, warn: noop, error: noop, fatal: noop, debug: noop, trace: noop,
    silent: noop, level: "silent", child: () => stub,
  };
  return stub as unknown as Logger;
}

export class AccountClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly internalSecret?: string;
  private readonly touchDebounceMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: Logger;
  private readonly lastTouch = new Map<string, number>();

  constructor(opts: AccountClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.internalSecret = opts.internalSecret;
    this.touchDebounceMs = opts.touchDebounceMs ?? 60_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.log = opts.logger ?? noopLogger();
  }

  // ---- gated (bearer + HMAC) ----------------------------------------------

  // Gated methods are NOT `async` — they must surface the missing-secret
  // throw synchronously (see `gated`). They still return a Promise.
  provisionSpecialist(input: ProvisionSpecialistInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/specialists/provision", {
      label: input.label,
      email: input.email,
      ...(input.creditCents != null ? { credit_cents: input.creditCents } : {}),
    }, ctx) as Promise<Json>;
  }

  createAgentSpecialist(input: AgentSpecialistInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/specialists/agent", {
      owner_id: input.ownerId,
      ...(input.label ? { label: input.label } : {}),
      ...(input.expiresInSeconds != null ? { expires_in_seconds: input.expiresInSeconds } : {}),
    }, ctx) as Promise<Json>;
  }

  disableSpecialist(id: string, opts?: { reason?: string }, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", `/api/specialists/${encodeURIComponent(id)}/disable`,
      opts?.reason ? { reason: opts.reason } : undefined, ctx) as Promise<Json>;
  }

  enableSpecialist(id: string, opts?: { reason?: string }, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", `/api/specialists/${encodeURIComponent(id)}/enable`,
      opts?.reason ? { reason: opts.reason } : undefined, ctx) as Promise<Json>;
  }

  ensureCustomer(input: EnsureCustomerInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/billing/ensure-customer", {
      specialist_id: input.specialistId,
      email: input.email,
    }, ctx) as Promise<Json>;
  }

  /** Fix folded in: sends specialist_id (not stripe_customer_id — that bug is retired). */
  meterBilling(input: MeterInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/billing/meter", {
      specialist_id: input.specialistId,
      cost_mills: input.costMills,
      identifier: input.identifier,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    }, ctx) as Promise<Json>;
  }

  /** Fix folded in: sends specialist_id (not stripe_customer_id). */
  creditBilling(input: CreditInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/billing/credit", {
      specialist_id: input.specialistId,
      amount_cents: input.amountCents,
      idempotency_key: input.idempotencyKey,
      ...(input.category ? { category: input.category } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.expiresAt ? { expires_at: input.expiresAt } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    }, ctx) as Promise<Json>;
  }

  createHold(input: HoldInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", "/api/billing/holds", {
      specialist_id: input.specialistId,
      cost_mills: input.costMills,
      identifier: input.identifier,
      ...(input.ttlSeconds != null ? { ttl_seconds: input.ttlSeconds } : {}),
    }, ctx) as Promise<Json>;
  }

  settleHold(id: string, input: SettleInput, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", `/api/billing/holds/${encodeURIComponent(id)}/settle`, {
      identifier: input.identifier,
      ...(input.finalCostMills != null ? { final_cost_mills: input.finalCostMills } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    }, ctx) as Promise<Json>;
  }

  releaseHold(id: string, ctx?: CallCtx): Promise<Json> {
    return this.gated("POST", `/api/billing/holds/${encodeURIComponent(id)}/release`, undefined, ctx) as Promise<Json>;
  }

  // ---- bearer-only --------------------------------------------------------

  async createSpecialist(input: CreateSpecialistInput, ctx?: CallCtx): Promise<Json> {
    return this.bearer("POST", "/api/specialists", {
      email: input.email,
      auth0_user_id: input.auth0UserId,
    }, ctx) as Promise<Json>;
  }

  async linkWallet(body: Json, ctx?: CallCtx): Promise<Json> {
    return this.bearer("POST", "/api/specialists/wallet", body, ctx) as Promise<Json>;
  }

  async getSpecialist(id: string, ctx?: CallCtx): Promise<Json> {
    return this.bearer("GET", `/api/specialists/${encodeURIComponent(id)}`, undefined, ctx) as Promise<Json>;
  }

  async getBalance(id: string, ctx?: CallCtx): Promise<Json> {
    return this.bearer("GET", `/api/billing/balance/${encodeURIComponent(id)}`, undefined, ctx) as Promise<Json>;
  }

  async createSpecialistKey(specialistId: string, body?: Json, ctx?: CallCtx): Promise<Json> {
    return this.bearer("POST", `/api/specialists/${encodeURIComponent(specialistId)}/keys`, body ?? {}, ctx) as Promise<Json>;
  }

  async listSpecialistKeys(specialistId: string, ctx?: CallCtx): Promise<unknown[]> {
    const body = await this.bearer("GET", `/api/specialists/${encodeURIComponent(specialistId)}/keys`, undefined, ctx);
    return Array.isArray(body) ? body : [];
  }

  async deleteSpecialistKey(specialistId: string, keyId: string, ctx?: CallCtx): Promise<Json | null> {
    try {
      return await this.bearer("DELETE", `/api/specialists/${encodeURIComponent(specialistId)}/keys/${encodeURIComponent(keyId)}`, undefined, ctx) as Json;
    } catch (err) {
      if (err instanceof AccountClientError && err.status === 404) return null;
      throw err;
    }
  }

  async createServiceKey(body?: Json, ctx?: CallCtx): Promise<Json> {
    return this.bearer("POST", "/api/keys", body ?? {}, ctx) as Promise<Json>;
  }

  async listServiceKeys(ctx?: CallCtx): Promise<unknown[]> {
    const body = await this.bearer("GET", "/api/keys", undefined, ctx);
    return Array.isArray(body) ? body : [];
  }

  /** §6.4 — DELETE /api/keys/:id; 404 → null (complete's contract). */
  async deleteKey(id: string, ctx?: CallCtx): Promise<Json | null> {
    try {
      return await this.bearer("DELETE", `/api/keys/${encodeURIComponent(id)}`, undefined, ctx) as Json;
    } catch (err) {
      if (err instanceof AccountClientError && err.status === 404) return null;
      throw err;
    }
  }

  // ---- §6.3 touchLastUsed (sync fire-and-forget, per-hash debounce) -------

  touchLastUsed(keyHash: string): void {
    const now = Date.now();
    const last = this.lastTouch.get(keyHash) ?? 0;
    if (now - last < this.touchDebounceMs) return;
    this.lastTouch.set(keyHash, now);

    // Fire-and-forget — NOTHING propagates, including gated()'s synchronous
    // missing-secret throw (an unconfigured adopter must degrade to stale
    // last_used_at, never to failed auth).
    try {
      void this.gated("POST", "/api/keys/touch", { key_hash: keyHash })
        .catch((err) => this.log.debug({ err: errShape(err) }, "account_touch_failed"));
    } catch (err) {
      this.log.debug({ err: errShape(err) }, "account_touch_skipped");
    }
  }

  // ---- transport ----------------------------------------------------------

  // NOTE: deliberately NOT `async`. The internalSecret check must throw
  // synchronously (before any promise is created) so callers can rely on a
  // synchronous `AccountClientError` rather than an unhandled rejection.
  private gated(
    method: string,
    path: string,
    body: Json | undefined,
    ctx?: CallCtx,
  ): Promise<Json | unknown[]> {
    if (!this.internalSecret) {
      // Synchronous throw — never sends a doomed request.
      throw new AccountClientError(0, "internal secret not configured");
    }
    return this.send(method, path, body, ctx, this.internalSecret);
  }

  private async bearer(
    method: string,
    path: string,
    body: Json | undefined,
    ctx?: CallCtx,
  ): Promise<Json | unknown[]> {
    return this.send(method, path, body, ctx, undefined);
  }

  private async send(
    method: string,
    path: string,
    body: Json | undefined,
    ctx: CallCtx | undefined,
    internalSecret: string | undefined,
  ): Promise<Json | unknown[]> {
    const url = `${this.baseUrl}${path}`;
    const rawBody = body !== undefined ? JSON.stringify(body) : "";
    const requestId = ctx?.requestId ?? generateRequestId();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "X-Request-Id": requestId,
    };

    if (internalSecret) {
      headers["X-Account-Internal-Auth"] = signInternal(internalSecret, method, url, rawBody);
    }

    const startedAt = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? rawBody : undefined,
      });
    } catch (err) {
      this.log.error(
        { err: errShape(err), direction: "outbound", service: "account", method, path, request_id: requestId },
        "outbound_request_failed",
      );
      throw err;
    }

    this.log.info(
      { direction: "outbound", service: "account", method, path, status: res.status, duration_ms: Date.now() - startedAt, request_id: requestId },
      "outbound_request",
    );

    if (!res.ok) {
      let detail = "";
      try { detail = await res.text(); } catch { /* ignore */ }
      throw new AccountClientError(res.status, `account ${method} ${path} -> ${res.status} ${detail}`.trim());
    }

    if (res.status === 204) return {};
    try {
      return (await res.json()) as Json | unknown[];
    } catch {
      return {};
    }
  }
}

/**
 * §6.1 HMAC signing — byte-exact to internal-gate.ts.
 *
 *   t         = Date.now()
 *   bodyHash  = sha256_hex(raw body bytes)   (empty body = hash of 0 bytes)
 *   canonical = METHOD + "\n" + pathname+search + "\n" + bodyHash + "\n" + t
 *   sig       = hmac_sha256_hex(internalSecret, canonical)   (lowercase hex)
 *   header    = "t=<t>,sig=<sig>"
 */
function signInternal(secret: string, method: string, url: string, rawBody: string): string {
  const t = Date.now();
  const parsed = new URL(url);
  const pathAndSearch = parsed.pathname + parsed.search;
  const bodyHash = createHash("sha256").update(rawBody).digest("hex");
  const canonical = `${method.toUpperCase()}\n${pathAndSearch}\n${bodyHash}\n${t}`;
  const sig = createHmac("sha256", secret).update(canonical).digest("hex");
  return `t=${t},sig=${sig}`;
}

function generateRequestId(): string {
  try {
    return randomUUID();
  } catch {
    return nanoid();
  }
}

function errShape(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name, message: err.message };
  return { name: "Error", message: String(err) };
}
