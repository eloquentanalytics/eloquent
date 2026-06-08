import type { AccountClient } from "./account-client.js";
import type { KeyMetadata, KeyStore, KeyStoreCallCtx } from "./store.js";

const ACCOUNT_SCHEMA = "account";

/**
 * Minimal Postgres surface (satisfied by `pg.Pool`) for DI / testing.
 */
export interface PgLike {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

/**
 * KeyStore adapter for account-owned API keys.
 *
 * Reads (`getByHash`, `listKeys`) query `account.api_keys` directly via the
 * documented hot-path cross-schema SELECT exception (CLAUDE.md §Auth,
 * SPEC §1.2, db/bootstrap.sql, dev/DATA_MODEL.md).
 *
 * Writes (`createKey`, `revokeById`, `touchLastUsed`) are delegated over
 * HTTP to the sibling account container via `AccountClient` — the
 * `complete` Postgres role only has SELECT on `account.api_keys`, so any
 * direct INSERT/UPDATE here would fail with `permission denied for table
 * api_keys`. The HTTP target is the in-network docker-compose service
 * (`ACCOUNT_BASE_URL=http://account:3000`), not the public origin.
 *
 * Auth-path gates applied in `getByHash` (kept in sync with
 * lib/account/src/lib/api-keys.ts `lookupApiKey`):
 *   - key.revoked_at must be null
 *   - key.expires_at must be null or in the future
 *   - specialist.disabled_at must be null (when the key has a specialist)
 *   - if the specialist has an owner_id, the owner's disabled_at must also
 *     be null
 * Any failed gate maps to `revoked: true` so the downstream middleware
 * (which only checks `meta.revoked`) rejects the key. This collapses all
 * rejection reasons into one outcome, matching SPEC §5.2.
 */
export class AccountKeyStore implements KeyStore {
  constructor(
    private readonly db: PgLike,
    private readonly client: AccountClient,
  ) {}

  /** Issue a service key. Delegates to `POST /api/keys` on the account container. */
  async createKey(opts?: { label?: string }, ctx?: KeyStoreCallCtx): Promise<{
    key: string;
    metadata: KeyMetadata;
  }> {
    return this.client.createServiceKey(opts?.label ?? "", ctx);
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `SELECT
         k.id            AS id,
         k.specialist_id AS specialist_id,
         k.label         AS label,
         k.created_at    AS created_at,
         k.last_used_at  AS last_used_at,
         k.revoked_at    AS revoked_at,
         k.expires_at    AS expires_at,
         s.disabled_at   AS specialist_disabled_at,
         s.owner_id      AS owner_id,
         o.disabled_at   AS owner_disabled_at
       FROM ${ACCOUNT_SCHEMA}.api_keys k
       LEFT JOIN ${ACCOUNT_SCHEMA}.specialists s ON s.id = k.specialist_id
       LEFT JOIN ${ACCOUNT_SCHEMA}.specialists o ON o.id = s.owner_id
       WHERE k.key_hash = $1`,
      [hash],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async listKeys(): Promise<KeyMetadata[]> {
    const res = await this.db.query(
      `SELECT id, specialist_id, label, created_at, last_used_at, revoked_at, expires_at
       FROM ${ACCOUNT_SCHEMA}.api_keys
       ORDER BY created_at DESC`,
    );
    return res.rows.map(rowToMetadata);
  }

  /**
   * Revoke a service key. Delegates to `DELETE /api/keys/{id}` on the
   * account container. Returns null if the account service reports the
   * key was not found (or was already revoked).
   *
   * NOTE: account does not yet expose `DELETE /api/keys/{id}` as of this
   * change — only `DELETE /api/specialists/:id/keys/:keyId` (owner-only).
   * Revocation will 404 against the current account container; tracked
   * as a follow-up so account can add the service-key revoke surface.
   * We still route through the HTTP client (not direct UPDATE) because
   * the complete role does not have UPDATE on `account.api_keys`.
   */
  async revokeById(id: string, ctx?: KeyStoreCallCtx): Promise<KeyMetadata | null> {
    return this.client.revokeServiceKey(id, ctx);
  }

  /**
   * No-op. Account auto-touches `last_used_at` as a best-effort side
   * effect of its own auth lookup (SPEC §5.2 step 7); there is no
   * dedicated HTTP endpoint for an external service to call, and the
   * complete role does not have UPDATE on `account.api_keys`, so we
   * cannot write directly either. The hot auth path on complete still
   * resolves keys correctly via `getByHash`; staleness of `last_used_at`
   * relative to complete-only traffic is the accepted trade-off until
   * account exposes a touch-by-hash endpoint.
   */
  async touchLastUsed(_hash: string): Promise<void> {
    /* intentional no-op — see method docstring */
  }
}

function rowToMetadata(row: Record<string, unknown>): KeyMetadata {
  const revokedAt = row.revoked_at;
  const expiresAt = row.expires_at;
  const specialistDisabled = row.specialist_disabled_at;
  const ownerId = row.owner_id;
  const ownerDisabled = row.owner_disabled_at;

  const keyInvalid =
    revokedAt != null
    || (expiresAt != null && toEpochMs(expiresAt) <= Date.now())
    || specialistDisabled != null
    || (ownerId != null && ownerDisabled != null);

  return {
    id: String(row.id),
    specialistId: typeof row.specialist_id === "string" ? row.specialist_id : null,
    label: typeof row.label === "string" ? row.label : "",
    createdAt: toEpochMs(row.created_at),
    lastUsedAt: row.last_used_at != null ? toEpochMs(row.last_used_at) : null,
    // Collapse all invalid-state reasons into the single `revoked` boolean
    // the downstream middleware checks (SPEC §5.2 — single null return).
    revoked: keyInvalid,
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
