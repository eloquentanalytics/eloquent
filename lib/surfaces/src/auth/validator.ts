/**
 * §3.1–3.2 Bearer-key validation.
 *
 * Canonical `lookupApiKey` semantics (account SPEC §5.2): prefix guard,
 * single LEFT-JOIN query, gates collapsing to one null, master-key bypass,
 * optional TTL cache. Service keys (specialist_id IS NULL) validate.
 */

import { hasKeyPrefix, hashKey } from "./keys.js";

/**
 * postgres.js-style tagged-template client. Structurally minimal so both the
 * real `postgres.Sql` and the test fake satisfy it. Returns the row array.
 */
export type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<unknown[]>;

export interface AuthResult {
  /** null for service keys and master. */
  specialistId: string | null;
  email: string | null;
  isMaster: boolean;
  /** owner_id === null — a specialist with no owner is itself an owner. */
  isOwner: boolean;
  method: "bearer" | "master" | "session";
}

export interface KeyValidatorOptions {
  db: Sql;
  /** "" for account itself (own search_path); "account" for every other service. */
  schema?: "account" | "";
  /** ELOQUENT_API_KEY; undefined/empty = no master bypass. */
  masterKey?: string;
  /** complete only — attributed as specialistId on the master path. */
  masterCallerSpecialistId?: string | null;
  /** default 0 (cache off); complete uses 60_000. */
  cacheTtlMs?: number;
  /** fire-and-forget touch hook, called once per successful validation. */
  onValidKey?: (keyHash: string) => void;
}

export interface KeyValidator {
  validate(token: string): Promise<AuthResult | null>;
  /** Drop the whole cache (called by the AccountClient on revoke). */
  clearCache(): void;
}

interface CacheEntry {
  result: AuthResult | null;
  expiresAt: number;
}

export function createKeyValidator(opts: KeyValidatorOptions): KeyValidator {
  const { db } = opts;
  const schema = opts.schema ?? "account";
  const masterKey = opts.masterKey;
  const masterCallerSpecialistId = opts.masterCallerSpecialistId ?? null;
  const cacheTtlMs = opts.cacheTtlMs ?? 0;
  const onValidKey = opts.onValidKey;

  const cache = cacheTtlMs > 0 ? new Map<string, CacheEntry>() : null;

  async function lookup(_token: string, keyHash: string): Promise<AuthResult | null> {
    // ONE query, LEFT JOIN (not INNER) — service keys (specialist_id NULL)
    // resolve. The schema prefix is baked into the template-literal strings
    // (fixed at factory construction) so the real postgres.js client sees
    // well-formed schema-qualified identifiers, not bound parameters.
    const rows = schema
      ? await db`
          SELECT
            k.id            AS key_id,
            k.specialist_id AS specialist_id,
            k.revoked_at    AS revoked_at,
            k.expires_at    AS expires_at,
            s.email         AS email,
            s.disabled_at   AS specialist_disabled_at,
            s.owner_id      AS owner_id,
            o.disabled_at   AS owner_disabled_at
          FROM account.api_keys k
          LEFT JOIN account.specialists s ON s.id = k.specialist_id
          LEFT JOIN account.specialists o ON o.id = s.owner_id
          WHERE k.key_hash = ${keyHash}
          LIMIT 1
        `
      : await db`
          SELECT
            k.id            AS key_id,
            k.specialist_id AS specialist_id,
            k.revoked_at    AS revoked_at,
            k.expires_at    AS expires_at,
            s.email         AS email,
            s.disabled_at   AS specialist_disabled_at,
            s.owner_id      AS owner_id,
            o.disabled_at   AS owner_disabled_at
          FROM api_keys k
          LEFT JOIN specialists s ON s.id = k.specialist_id
          LEFT JOIN specialists o ON o.id = s.owner_id
          WHERE k.key_hash = ${keyHash}
          LIMIT 1
        `;

    if (!rows || rows.length === 0) return null;
    const row = rows[0] as Record<string, unknown>;

    // Gates, all collapsing to a single null (no reason leakage).
    if (row["revoked_at"]) return null;
    if (row["expires_at"] && toEpochMs(row["expires_at"]) <= Date.now()) return null;

    const specialistId = (row["specialist_id"] as string | null) ?? null;
    if (specialistId) {
      if (row["specialist_disabled_at"]) return null;
      // Owner-disabled gate applies whenever the key belongs to a specialist
      // (the LEFT JOIN's owner row is selected via s.owner_id; a set
      // owner_disabled_at means the owner is disabled). It does NOT apply to
      // service keys (specialist_id null), per §3.2.
      if (row["owner_disabled_at"]) return null;
    }

    return {
      specialistId,
      email: (row["email"] as string | null) ?? null,
      isMaster: false,
      // owner_id null → this specialist has no owner, i.e. it is an owner.
      isOwner: specialistId != null && row["owner_id"] == null,
      method: "bearer",
    };
  }

  return {
    async validate(token: string): Promise<AuthResult | null> {
      // Master-key bypass — exact string equality, only when configured and
      // non-empty. Short-circuits before the prefix guard and the DB.
      if (masterKey && token === masterKey) {
        return {
          specialistId: masterCallerSpecialistId,
          email: null,
          isMaster: true,
          isOwner: true,
          method: "master",
        };
      }

      // Prefix guard — reject non-eqk- tokens without touching the DB.
      if (!hasKeyPrefix(token)) return null;

      const keyHash = hashKey(token);

      if (cache) {
        const now = Date.now();
        const hit = cache.get(keyHash);
        if (hit && hit.expiresAt > now) {
          if (hit.result && onValidKey) onValidKey(keyHash);
          return hit.result;
        }
        const result = await lookup(token, keyHash);
        cache.set(keyHash, { result, expiresAt: now + cacheTtlMs });
        if (result && onValidKey) onValidKey(keyHash);
        return result;
      }

      const result = await lookup(token, keyHash);
      if (result && onValidKey) onValidKey(keyHash);
      return result;
    },

    clearCache(): void {
      cache?.clear();
    },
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
