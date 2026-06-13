/**
 * bearer.test.ts — SPEC §4.1, §4.5 through the REAL app factory.
 *
 * The /v1/* auth boundary on the shared eloquentsurfaces/auth module, now
 * backed by the HTTP key-lookup adapter (§4.5) instead of a cross-schema
 * SELECT:
 *   - the OpenAI 401 envelope on missing / invalid / revoked tokens (§4.5)
 *   - service keys (specialist_id IS NULL) authenticate         [§4.5.1 #1]
 *   - non-eqk- tokens rejected with zero lookup calls           [auth.md §9 #3]
 *   - master key short-circuits the lookup                      [§4.1 #1]
 *   - account 404 (revoked/expired/disabled) collapses to one 401 [§4.1 #3]
 *   - no separate touchLastUsed call is made                    [§4.6]
 *   - master-key-unset → /v1/* enforcement disabled             [§4.5]
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  buildAuthApp,
  fetchApp,
  bearer,
  lookupCalls,
  lookupHit,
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

  it("unknown eqk- token → 401 OpenAI envelope (account 404)", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer("eqk-unknown-token"),
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
  });

  it("non-eqk- bearer is rejected with 401 and zero lookup calls", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer("sk-not-a-platform-key"),
      body: chatBody(),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    expect(lookupCalls(h)).toHaveLength(0);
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
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(SERVICE_BEARER),
      body: chatBody(),
    });
    expect(res.status).not.toBe(401);
    expect(lookupCalls(h).length).toBeGreaterThan(0);
  });

  it("master key passes auth without any lookup call to account", async () => {
    const res = await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(MASTER_KEY),
      body: chatBody(),
    });
    expect(res.status).not.toBe(401);
    expect(lookupCalls(h)).toHaveLength(0);
  });

  it("revoked, expired, and disabled keys collapse to the same 401 body", async () => {
    // account collapses all rejection reasons to a single 404 {valid:false};
    // none of these tokens is seeded as a hit, so all four miss identically.
    const fresh = buildAuthApp({ hits: {} });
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

  it("successful validation makes NO separate touchLastUsed call (§4.6)", async () => {
    await fetchApp(h.app, ROUTE, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: chatBody(),
    });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });

  it("a hit resolves the specialist behind the key (caller billing root)", async () => {
    const fresh = buildAuthApp({
      hits: {
        [OWNER_BEARER]: lookupHit({
          specialistId: "abcabcab-1111-2222-3333-444455556666",
        }),
      },
    });
    const res = await fetchApp(fresh.app, ROUTE, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: chatBody(),
    });
    // Not a 401 — the key resolved; the chat handler then runs with the
    // resolved caller specialist (no caller-specialist 401).
    expect(res.status).not.toBe(401);
  });
});
