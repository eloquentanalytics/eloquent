/**
 * lookup-http.test.ts — SPEC §4.5 / §4.6.
 *
 * Key validation is an HTTP call to account's POST /api/keys/lookup, not a
 * cross-schema SELECT. This file pins the new behavior:
 *   - the lookup wire shape: POST {ACCOUNT_BASE_URL}/api/keys/lookup with
 *     Authorization: Bearer <ACCOUNT_API_KEY>, X-Account-Internal-Auth HMAC,
 *     X-Request-Id, and a JSON body {"key": "<plaintext eqk-…>"};
 *   - the TTL cache fronts the lookup — one round-trip per key per window;
 *   - fail-closed: account unreachable on a cache miss → 503 (not 401),
 *     for both a transport failure and a non-200/404 status;
 *   - master-key-only deployment (no ACCOUNT_INTERNAL_SECRET): issued keys
 *     fail closed, the master bypass still works.
 */

import { describe, it, expect } from "vitest";
import {
  buildAuthApp,
  fetchApp,
  bearer,
  lookupCalls,
  ACCOUNT_BASE_URL,
  ACCOUNT_API_KEY,
  MASTER_KEY,
  OWNER_BEARER,
  UNAUTHORIZED_ENVELOPE,
} from "./_auth-setup.js";

const ROUTE = "/v1/chat/completions";

function chatBody(): string {
  return JSON.stringify({
    specialist_id: "33333333-3333-3333-3333-333333333333",
    model: "m",
    messages: [{ role: "user", content: "hi" }],
  });
}

describe("HTTP key lookup (SPEC §4.5)", () => {
  describe("wire shape", () => {
    it("POSTs the plaintext key to {ACCOUNT_BASE_URL}/api/keys/lookup with Bearer + HMAC", async () => {
      const h = buildAuthApp();
      await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });

      const calls = lookupCalls(h);
      expect(calls).toHaveLength(1);
      const call = calls[0];
      expect(call.url).toBe(`${ACCOUNT_BASE_URL}/api/keys/lookup`);
      expect(call.method).toBe("POST");
      // plaintext key in the body, not a hash (account is the hashing owner)
      expect(call.body.key).toBe(OWNER_BEARER);
      // bearer layer
      expect(call.headers["Authorization"]).toBe(`Bearer ${ACCOUNT_API_KEY}`);
      // HMAC internal-gate layer: "t=<ms>,sig=<hex>"
      const hmac = call.headers["X-Account-Internal-Auth"];
      expect(hmac).toMatch(/^t=\d+,sig=[0-9a-f]{64}$/);
      // correlation
      expect(call.headers["X-Request-Id"]).toBeTruthy();
    });

    it("never sends a non-eqk- token over the wire (prefix guard first)", async () => {
      const h = buildAuthApp();
      await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer("sk-openai-style"),
        body: chatBody(),
      });
      expect(lookupCalls(h)).toHaveLength(0);
    });
  });

  describe("TTL cache (one round-trip per key per window)", () => {
    it("caches a hit: second request within the TTL makes no second lookup", async () => {
      const h = buildAuthApp({ keyCacheTtlMs: 60_000 });
      for (let i = 0; i < 3; i++) {
        await fetchApp(h.app, ROUTE, {
          method: "POST",
          headers: bearer(OWNER_BEARER),
          body: chatBody(),
        });
      }
      expect(lookupCalls(h)).toHaveLength(1);
    });

    it("caches a miss: repeated unknown key does not re-hit account within the TTL", async () => {
      const h = buildAuthApp({ keyCacheTtlMs: 60_000, hits: {} });
      for (let i = 0; i < 3; i++) {
        await fetchApp(h.app, ROUTE, {
          method: "POST",
          headers: bearer("eqk-nope"),
          body: chatBody(),
        });
      }
      expect(lookupCalls(h)).toHaveLength(1);
    });

    it("with the cache off (ttl=0) every request hits account", async () => {
      const h = buildAuthApp({ keyCacheTtlMs: 0 });
      for (let i = 0; i < 3; i++) {
        await fetchApp(h.app, ROUTE, {
          method: "POST",
          headers: bearer(OWNER_BEARER),
          body: chatBody(),
        });
      }
      expect(lookupCalls(h)).toHaveLength(3);
    });
  });

  describe("fail-closed on account-unreachable (§4.5)", () => {
    it("a transport failure on a cache miss → 503, not 401", async () => {
      const h = buildAuthApp();
      h.fetch.failWith(new Error("ECONNREFUSED"));
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).toBe(503);
    });

    it("a 5xx from account → 503", async () => {
      const h = buildAuthApp();
      h.fetch.respondStatus(500, { error: "boom" });
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).toBe(503);
    });

    it("a 401/403 (complete's own bearer rejected) → 503, not 401 (config error, not caller-key rejection)", async () => {
      const h = buildAuthApp();
      h.fetch.respondStatus(403, { error: "forbidden" });
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).toBe(503);
    });

    it("a cached verdict keeps serving while account is down (outage < TTL)", async () => {
      const h = buildAuthApp({ keyCacheTtlMs: 60_000 });
      // Warm the cache.
      const ok = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(ok.status).not.toBe(401);
      // Now account goes down. The cached hit still serves (no 503).
      h.fetch.failWith(new Error("ECONNREFUSED"));
      const cached = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(cached.status).not.toBe(401);
      expect(cached.status).not.toBe(503);
      expect(lookupCalls(h)).toHaveLength(1);
    });

    it("the 503 body is the OpenAI envelope with type service_unavailable", async () => {
      const h = buildAuthApp();
      h.fetch.failWith(new Error("ECONNREFUSED"));
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error?: { type?: string } };
      expect(body.error?.type).toBe("service_unavailable");
    });
  });

  describe("master-key-only deployment (no ACCOUNT_INTERNAL_SECRET)", () => {
    it("the master key still authenticates with no lookup call", async () => {
      const h = buildAuthApp({ internalSecret: undefined });
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(MASTER_KEY),
        body: chatBody(),
      });
      expect(res.status).not.toBe(401);
      expect(lookupCalls(h)).toHaveLength(0);
    });

    it("an issued eqk- key fails closed (401) and is never sent unsignable to account", async () => {
      const h = buildAuthApp({ internalSecret: undefined });
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
      expect(lookupCalls(h)).toHaveLength(0);
    });
  });
});
