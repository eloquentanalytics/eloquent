/**
 * Unit tests for `lib/account/src/lib/session.ts`.
 *
 * The integration tests already exercise the HTTP cookie-handling surface
 * (web-auth-gate, oauth-flow). Here we focus on the pure helpers:
 *   - sealSession / unsealSession round-trip
 *   - tamper rejection returns null (not throw)
 *   - TTL expiry returns null
 *   - wrong-secret returns null
 *   - the exported cookie name constant matches the SPEC value
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  sealSession,
  unsealSession,
  SESSION_COOKIE_NAME,
  type SessionData,
} from "../../src/lib/session.js";

// iron-webcrypto requires at least 32 bytes for the password.
const SECRET = "test-secret-32-bytes-min-length-padding!";
const ALT_SECRET = "alternate-secret-32-bytes-padding-aaaaa!";

const SAMPLE: SessionData = {
  specialistId: "spec-1",
  auth0UserId: "auth0|u",
  email: "u@example.com",
  name: "U",
  picture: "https://example.com/pic.png",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("session", () => {
  describe("SESSION_COOKIE_NAME", () => {
    it("is the SPEC-specified cookie name distinct from polls's ep_session", () => {
      expect(SESSION_COOKIE_NAME).toBe("eq_account_session");
    });
  });

  describe("sealSession + unsealSession round-trip", () => {
    it("recovers the exact same payload", async () => {
      const sealed = await sealSession(SAMPLE, SECRET);
      expect(typeof sealed).toBe("string");
      expect(sealed.length).toBeGreaterThan(0);

      const recovered = await unsealSession(sealed, SECRET);
      expect(recovered).toEqual(SAMPLE);
    });

    it("works for the minimal SessionData (no name/picture)", async () => {
      const minimal: SessionData = {
        specialistId: "spec-x",
        auth0UserId: "auth0|x",
        email: "x@y.z",
      };
      const sealed = await sealSession(minimal, SECRET);
      const recovered = await unsealSession(sealed, SECRET);
      expect(recovered).toEqual(minimal);
    });

    it("produces a non-deterministic ciphertext for the same payload (random IV)", async () => {
      const a = await sealSession(SAMPLE, SECRET);
      const b = await sealSession(SAMPLE, SECRET);
      expect(a).not.toBe(b);
    });
  });

  describe("rejection paths", () => {
    it("returns null for a tampered cookie (swallowed exception)", async () => {
      const sealed = await sealSession(SAMPLE, SECRET);
      // Flip a character somewhere in the middle of the seal.
      const tampered =
        sealed.slice(0, sealed.length - 4) +
        (sealed.endsWith("A") ? "B" : "A") +
        sealed.slice(sealed.length - 3);
      const recovered = await unsealSession(tampered, SECRET);
      expect(recovered).toBeNull();
    });

    it("returns null when the secret does not match", async () => {
      const sealed = await sealSession(SAMPLE, SECRET);
      const recovered = await unsealSession(sealed, ALT_SECRET);
      expect(recovered).toBeNull();
    });

    it("returns null for garbage input", async () => {
      const recovered = await unsealSession("not-a-real-seal", SECRET);
      expect(recovered).toBeNull();
    });

    it("returns null for an empty string", async () => {
      const recovered = await unsealSession("", SECRET);
      expect(recovered).toBeNull();
    });
  });

  describe("TTL expiry", () => {
    it("returns null once the session is older than the 7-day TTL", async () => {
      // Seal at "now", then jump forward >7d and try to unseal.
      const sealed = await sealSession(SAMPLE, SECRET);

      // Sanity: just-after-seal still works.
      const fresh = await unsealSession(sealed, SECRET);
      expect(fresh).toEqual(SAMPLE);

      // 8 days later (7d TTL + 1d slack).
      const eightDaysMs = 8 * 24 * 60 * 60 * 1000;
      vi.useFakeTimers();
      vi.setSystemTime(new Date(Date.now() + eightDaysMs));

      const expired = await unsealSession(sealed, SECRET);
      expect(expired).toBeNull();
    });
  });
});
