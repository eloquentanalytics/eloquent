/**
 * Test-local replica of account's internal-gate verification logic.
 *
 * Mirrors lib/account/src/middleware/internal-gate.ts (§6.1 of auth.md).
 *
 * Canonical string:
 *   METHOD\n
 *   pathname+search\n
 *   sha256hex(rawBody)\n
 *   t
 *
 * Header: X-Account-Internal-Auth: t=<t>,sig=<sig>
 *
 * Verification: HMAC-SHA256 hex, ±300 s skew, timingSafeEqual on equal-length hex.
 */

import { createHmac, timingSafeEqual, createHash } from "node:crypto";

export const DEFAULT_SKEW_SECONDS = 300;

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256")
    .update(data)
    .digest("hex");
}

export function hmacSha256Hex(secret: string, message: string): string {
  return createHmac("sha256", secret)
    .update(message)
    .digest("hex");
}

export function buildCanonical(
  method: string,
  url: string,
  rawBody: string | Uint8Array,
  t: number,
): string {
  const parsed = new URL(url);
  const pathAndSearch = parsed.pathname + parsed.search;
  const bodyHash = sha256Hex(rawBody);
  return `${method}\n${pathAndSearch}\n${bodyHash}\n${t}`;
}

export function signRequest(
  secret: string,
  method: string,
  url: string,
  rawBody: string | Uint8Array,
  t: number,
): string {
  const canonical = buildCanonical(method, url, rawBody, t);
  const sig = hmacSha256Hex(secret, canonical);
  return `t=${t},sig=${sig}`;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
}

export function verifyInternalAuth(
  secret: string,
  method: string,
  url: string,
  rawBody: string | Uint8Array,
  header: string,
  nowMs: number = Date.now(),
  skewSeconds: number = DEFAULT_SKEW_SECONDS,
): VerifyResult {
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const eqIdx = part.indexOf("=");
      return [part.slice(0, eqIdx).trim(), part.slice(eqIdx + 1).trim()];
    }),
  );

  const t = Number(parts["t"]);
  const sig = parts["sig"];

  if (!t || !sig) {
    return { ok: false, reason: "missing t or sig" };
  }

  const skewMs = skewSeconds * 1000;
  if (Math.abs(nowMs - t) > skewMs) {
    return { ok: false, reason: `clock skew: |${nowMs} - ${t}| > ${skewMs}ms` };
  }

  const canonical = buildCanonical(method, url, rawBody, t);
  const expected = hmacSha256Hex(secret, canonical);

  // constant-time compare — requires equal length
  if (sig.length !== expected.length) {
    return { ok: false, reason: "hex length mismatch (possible truncation)" };
  }

  const equal = timingSafeEqual(
    Buffer.from(sig, "hex"),
    Buffer.from(expected, "hex"),
  );

  return equal ? { ok: true } : { ok: false, reason: "signature mismatch" };
}
