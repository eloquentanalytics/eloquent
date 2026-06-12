/**
 * HTTP-backed key validator (SPEC §4.5 / §4.6).
 *
 * Key validation is delegated to account's `POST /api/keys/lookup`
 * (account SPEC §6.3) — account is the sole owner of validation and
 * touches `last_used_at` itself while serving the lookup, so complete
 * makes no separate touch call.
 *
 * This validator conforms to the surfaces `KeyValidator` interface
 * (`validate(token) → AuthResult | null`, `clearCache()`) and keeps the
 * same master-bypass / prefix-guard / TTL-cache behavior the prior
 * `createKeyValidator`-over-`poolToSql` path had. The single change is the
 * cache-miss leg: instead of a cross-schema SELECT it POSTs the *plaintext*
 * key to account, signed with the same `X-Account-Internal-Auth` HMAC the
 * shared `AccountClient` uses for internal-gated calls.
 *
 * It is NOT built on `createKeyValidator`: that factory hashes the token
 * and hands its `Sql` leg only the hash, whereas account's lookup is the
 * hashing owner and must receive the plaintext key (account §6.3). So the
 * small master/prefix/cache shell is reproduced here around the plaintext
 * HTTP lookup. Promoting this validator into `eloquentsurfaces/auth` for
 * cross-service reuse is a deferred follow-up.
 *
 * Fail-closed: when account is unreachable on a cache miss (transport
 * error, or any status other than 200/404), `validate` throws
 * `AccountUnreachableError`. complete's `/v1/*` error boundary maps that to
 * a 503 (server.ts). Cached verdicts keep serving within the TTL window.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { hasKeyPrefix, type AuthResult, type KeyValidator } from "eloquentsurfaces/auth";

/** Raised when the lookup cannot produce a verdict (account unreachable). */
export class AccountUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountUnreachableError";
  }
}

export interface HttpKeyValidatorOptions {
  /** Origin of the account service (ACCOUNT_BASE_URL). */
  baseUrl: string;
  /** Bearer presented to account (ACCOUNT_API_KEY). */
  apiKey: string;
  /**
   * HMAC secret for account's internal gate (ACCOUNT_INTERNAL_SECRET).
   * Required to validate issued keys — when omitted, the lookup cannot be
   * signed, so issued (eqk-) tokens fail closed (validate → null) without
   * ever touching the wire. The master path is unaffected.
   */
  internalSecret?: string;
  /** ELOQUENT_API_KEY; undefined/empty = no master bypass. */
  masterKey?: string;
  /** Attributed as specialistId on the master path. */
  masterCallerSpecialistId?: string | null;
  /** Validator cache TTL in ms; 0 = cache off. */
  cacheTtlMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

interface CacheEntry {
  result: AuthResult | null;
  expiresAt: number;
}

/** account POST /api/keys/lookup 200 hit body (account §6.3). */
interface LookupHitBody {
  valid: true;
  specialistId: string | null;
  email: string | null;
  isOwner: boolean;
  keyId: string;
  keyPrefix: string;
}

export function createHttpKeyValidator(
  opts: HttpKeyValidatorOptions,
): KeyValidator {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const apiKey = opts.apiKey;
  const internalSecret = opts.internalSecret;
  const masterKey = opts.masterKey;
  const masterCallerSpecialistId = opts.masterCallerSpecialistId ?? null;
  const cacheTtlMs = opts.cacheTtlMs ?? 0;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const cache = cacheTtlMs > 0 ? new Map<string, CacheEntry>() : null;

  async function lookup(token: string): Promise<AuthResult | null> {
    // No secret → cannot sign the internal-gated lookup. Fail closed
    // without sending an unsignable request (master-only deployment).
    if (!internalSecret) return null;

    const url = `${baseUrl}/api/keys/lookup`;
    const rawBody = JSON.stringify({ key: token });
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-Request-Id": generateRequestId(),
      "X-Account-Internal-Auth": signInternal(internalSecret, "POST", url, rawBody),
    };

    let res: Response;
    try {
      res = await fetchImpl(url, { method: "POST", headers, body: rawBody });
    } catch (err) {
      throw new AccountUnreachableError(
        `account /api/keys/lookup unreachable: ${errMessage(err)}`,
      );
    }

    if (res.status === 404) return null;
    if (res.status !== 200) {
      // 5xx, or a 401/403 meaning complete's OWN bearer/HMAC was rejected —
      // a misconfiguration, not a caller-key rejection. Fail closed → 503.
      throw new AccountUnreachableError(
        `account /api/keys/lookup -> ${res.status}`,
      );
    }

    let body: LookupHitBody;
    try {
      body = (await res.json()) as LookupHitBody;
    } catch (err) {
      throw new AccountUnreachableError(
        `account /api/keys/lookup returned unparseable body: ${errMessage(err)}`,
      );
    }

    return {
      specialistId: body.specialistId ?? null,
      email: body.email ?? null,
      isMaster: false,
      isOwner: body.isOwner === true,
      method: "bearer",
    };
  }

  return {
    async validate(token: string): Promise<AuthResult | null> {
      // Master-key bypass — exact string equality, only when configured and
      // non-empty. Short-circuits before the prefix guard and the network.
      if (masterKey && token === masterKey) {
        return {
          specialistId: masterCallerSpecialistId,
          email: null,
          isMaster: true,
          isOwner: true,
          method: "master",
        };
      }

      // Prefix guard — reject non-eqk- tokens without touching the network.
      if (!hasKeyPrefix(token)) return null;

      if (cache) {
        const now = Date.now();
        const hit = cache.get(token);
        if (hit && hit.expiresAt > now) return hit.result;
        // A miss throw (account unreachable) is NOT cached — it propagates
        // to the 503 boundary, and a later request retries the lookup.
        const result = await lookup(token);
        cache.set(token, { result, expiresAt: now + cacheTtlMs });
        return result;
      }

      return lookup(token);
    },

    clearCache(): void {
      cache?.clear();
    },
  };
}

/**
 * §6.1 HMAC signing — byte-exact to account's internal-gate.ts (and the
 * shared AccountClient's signer):
 *
 *   t         = Date.now()
 *   bodyHash  = sha256_hex(raw body bytes)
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
    return `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
