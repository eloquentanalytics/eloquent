/**
 * bearer.test.ts — SPEC §4.1, §4.5 through the REAL app factory.
 *
 * The /v1/* auth boundary on the shared eloquentsurfaces/auth module:
 *   - the OpenAI 401 envelope on missing / invalid / revoked tokens (§4.5)
 *   - service keys (specialist_id IS NULL) authenticate         [§4.5.1 #1]
 *   - non-eqk- tokens rejected with zero DB queries             [auth.md §9 #3]
 *   - master key short-circuits the DB                          [§4.1 #1]
 *   - revoked / expired / disabled collapse to one 401 body     [§4.1 #3]
 *   - onValidKey → accountClient.touchLastUsed(keyHash)         [§4.5]
 *   - master-key-unset → /v1/* enforcement disabled             [§4.5]
 */

import { describe, it, expect, beforeEach } from "vitest";
import { hashKey } from "eloquentsurfaces/auth";
import {
  buildAuthApp,
  seedStandardKeys,
  seedKeys,
  keyRow,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  SERVICE_BEARER,
  UNAUTHORIZED_ENVELOPE,
  type AuthTestHarness,
} from "./_auth-setup.js";

const ROUTE = "/v1/chat/completions";

/** A body that passes the chat-route zod schema (so we exercise auth, not 400). */
function chatBody(): string {
  return JSON.stringify({
    specialist_id: "33333333-3333-3333-3333-333333333333",
    model: "m",
    messages: [{ role: "user", content: "hi" }],
  });
}

describe("/v1/* bearer auth (SPEC §4.1, §4.5)", () => {
  let h: AuthTestHarness;

  beforeEach(() => {
    h = buildAuthApp();
    seedStandardKeys(h.sql);
  });

  it("missing Authorization header → 401 OpenAI envelope", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
  });

  it("unknown eqk- token → 401 OpenAI envelope", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer("eqk-unknown-token"),
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
  });

  it("non-eqk- bearer is rejected with 401 and zero DB queries", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer("sk-not-a-platform-key"),
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    const keyLookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(keyLookups).toHaveLength(0);
  });

  it("empty bearer token → 401 OpenAI envelope", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: { Authorization: "Bearer ", "Content-Type": "application/json" },
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
  });

  it("service key (specialist_id IS NULL) authenticates — not a 401", async () => {
    // Pre-adoption the row collapsed to revoked; the LEFT JOIN keeps it.
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(SERVICE_BEARER),
      body: chatBody(),
    });
    expect(res.status).not.toBe(401);
    const lookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(lookups.length).toBeGreaterThan(0);
  });

  it("master key passes auth without touching account.api_keys", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(MASTER_KEY),
      body: chatBody(),
    });
    expect(res.status).not.toBe(401);
    const lookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(lookups).toHaveLength(0);
  });

  it("revoked, expired, and disabled keys collapse to the same 401 body", async () => {
    const past = new Date("2020-01-01T00:00:00Z");
    const fresh = buildAuthApp();
    seedKeys(fresh.sql, {
      "eqk-revoked": keyRow({ revoked_at: past }),
      "eqk-expired": keyRow({ expires_at: past }),
      "eqk-disabled": keyRow({ specialist_disabled_at: past }),
      "eqk-owner-dead": keyRow({
        specialist_id: "44444444-4444-4444-4444-444444444444",
        owner_id: "55555555-5555-5555-5555-555555555555",
        owner_disabled_at: past,
      }),
    });

    for (const token of [
      "eqk-revoked",
      "eqk-expired",
      "eqk-disabled",
      "eqk-owner-dead",
    ]) {
      const res = await fetchApp(fresh.app, ROUTE, {
        method: "POST",
        headers: bearer(token),
        body: chatBody(),
      });
      expect(res.status, token).toBe(401);
      expect(await res.json(), token).toEqual(UNAUTHORIZED_ENVELOPE);
    }
  });

  it("successful validation fires accountClient.touchLastUsed with the key hash", async () => {
    await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: chatBody(),
    });
    expect(h.accountClient.touchCalls).toContain(hashKey(OWNER_BEARER));
  });

  it("failed validation does not fire touchLastUsed", async () => {
    await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer("eqk-unknown"),
      body: chatBody(),
    });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });

  it("master key does NOT fire touchLastUsed (never hashed against the store)", async () => {
    await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(MASTER_KEY),
      body: chatBody(),
    });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });
});

