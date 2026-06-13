/**
 * Pure cohort-match helper for the persisted catalog's exposure gate.
 *
 * An experiment access pattern is shown to a visitor iff their
 * `visitor_fingerprint` (the salt-free hex digest telemetry already computes)
 * lands in the experiment's cohort bucket. The only rule shape v1 understands
 * is `{ by: "fingerprint", mod, bucket }`; every other shape — and a missing
 * fingerprint — fails CLOSED (the visitor is not in any cohort), so a malformed
 * rule never accidentally widens exposure.
 *
 * No DB, no clock, no framework: a pure function so it gets its own unit.
 */

import type { CohortRule, FingerprintCohortRule } from "./types.js";

/**
 * Map a hex fingerprint into `[0, mod)` deterministically. The fingerprint is a
 * 12-char hex digest (computeVisitorFingerprint); we fold it into a 32-bit
 * accumulator hex-digit by hex-digit so the whole string contributes (a single
 * parseInt would overflow Number precision past 13 hex digits) and take it
 * modulo `mod`.
 */
export function fingerprintBucket(fingerprint: string, mod: number): number {
  if (!Number.isInteger(mod) || mod <= 0) return 0;
  let acc = 0;
  for (const ch of fingerprint) {
    const digit = parseInt(ch, 16);
    if (Number.isNaN(digit)) continue;
    // acc = (acc * 16 + digit) mod 2^31, kept well inside safe-integer range.
    acc = (acc * 16 + digit) % 0x7fffffff;
  }
  return acc % mod;
}

function isFingerprintRule(rule: unknown): rule is FingerprintCohortRule {
  if (!rule || typeof rule !== "object") return false;
  const r = rule as Record<string, unknown>;
  return (
    r["by"] === "fingerprint" &&
    typeof r["mod"] === "number" &&
    typeof r["bucket"] === "number"
  );
}

/**
 * Whether `fingerprint` is in the cohort described by `rule`. Fails closed:
 * returns false for a missing fingerprint, an unrecognized rule shape, a null
 * rule, or a non-positive modulus.
 */
export function matchesCohort(rule: CohortRule, fingerprint: string | undefined): boolean {
  if (!fingerprint) return false;
  if (!isFingerprintRule(rule)) return false;
  if (!Number.isInteger(rule.mod) || rule.mod <= 0) return false;
  return fingerprintBucket(fingerprint, rule.mod) === rule.bucket;
}
