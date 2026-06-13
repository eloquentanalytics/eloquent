/**
 * Tests for the pure cohort-match helper.
 *
 * A `cohort_rule` of the form `{ by: "fingerprint", mod, bucket }` assigns a
 * visitor (identified by the `visitor_fingerprint` telemetry already computes)
 * to a bucket: `hash(fingerprint) % mod === bucket`. An experiment access
 * pattern is shown to a visitor iff their fingerprint lands in the rule's
 * bucket. The helper is pure (no DB, no clock) so it gets its own unit.
 *
 * RED until src/catalog/cohort.js lands.
 */

import { describe, expect, it } from "vitest";
import { matchesCohort, fingerprintBucket } from "../../src/catalog/cohort.js";

describe("fingerprintBucket — deterministic hex bucketing", () => {
  it("is stable for the same fingerprint + mod", () => {
    const a = fingerprintBucket("7ad6abec8ea0", 2);
    const b = fingerprintBucket("7ad6abec8ea0", 2);
    expect(a).toBe(b);
  });

  it("returns a value in [0, mod)", () => {
    for (const mod of [2, 3, 5, 10]) {
      const b = fingerprintBucket("deadbeefcafe", mod);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(mod);
    }
  });

  it("different fingerprints can land in different buckets", () => {
    // mod 2 over a spread of fingerprints should produce both 0 and 1.
    const buckets = new Set(
      ["000000000001", "000000000002", "000000000003", "000000000004"].map((f) =>
        fingerprintBucket(f, 2),
      ),
    );
    expect(buckets.size).toBe(2);
  });

  it("treats the fingerprint as hex (parses 'ff' as 255, not a string)", () => {
    // 0xff = 255; 255 % 10 = 5
    expect(fingerprintBucket("ff", 10)).toBe(5);
  });
});

describe("matchesCohort — fingerprint rule", () => {
  it("returns true when the fingerprint's bucket equals the rule bucket", () => {
    // Pick a fingerprint, compute its bucket, then assert the rule built for
    // that bucket matches.
    const fp = "7ad6abec8ea0";
    const bucket = fingerprintBucket(fp, 2);
    expect(matchesCohort({ by: "fingerprint", mod: 2, bucket }, fp)).toBe(true);
  });

  it("returns false when the fingerprint lands in a different bucket", () => {
    const fp = "7ad6abec8ea0";
    const bucket = fingerprintBucket(fp, 2);
    const other = bucket === 0 ? 1 : 0;
    expect(matchesCohort({ by: "fingerprint", mod: 2, bucket: other }, fp)).toBe(false);
  });

  it("returns false when no fingerprint is supplied", () => {
    expect(matchesCohort({ by: "fingerprint", mod: 2, bucket: 0 }, undefined)).toBe(false);
  });

  it("returns false for an unrecognized rule shape (fail closed)", () => {
    // An unknown `by` should never accidentally include a visitor.
    expect(matchesCohort({ by: "geo", region: "us" } as never, "7ad6abec8ea0")).toBe(false);
  });

  it("returns false for a null / malformed rule (fail closed)", () => {
    expect(matchesCohort(null as never, "7ad6abec8ea0")).toBe(false);
    expect(matchesCohort({} as never, "7ad6abec8ea0")).toBe(false);
  });

  it("treats mod <= 0 as a non-match (fail closed, no divide-by-zero)", () => {
    expect(matchesCohort({ by: "fingerprint", mod: 0, bucket: 0 }, "7ad6abec8ea0")).toBe(false);
  });
});
