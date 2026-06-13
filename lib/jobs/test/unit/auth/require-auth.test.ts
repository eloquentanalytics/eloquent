/**
 * require-auth.test.ts — SPEC §4.5 soft/hard split.
 *
 * complete mounts the shared createAuthMiddleware in resolve-only mode
 * (required:false) and then a complete-local requireAuth that hard-fails
 * with the OpenAI envelope. requireAuth honors complete's documented
 * master-key-unset pass-through: when no master key is configured, /v1/*
 * enforcement is disabled entirely (pre-adoption behavior, preserved).
 *
 * Driven through the REAL app factory so the HTTP-lookup-backed validator
 * (§4.5) is exercised end to end, not a hand-built one.
 */

import { describe, it, expect } from "vitest";
import {
  buildAuthApp,
  fetchApp,
  bearer,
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

describe("requireAuth (SPEC §4.5)", () => {
  describe("master key configured (enforcement on)", () => {
    it("master key passes", async () => {
      const h = buildAuthApp();
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(MASTER_KEY),
        body: chatBody(),
      });
      expect(res.status).not.toBe(401);
    });

    it("valid issued key passes", async () => {
      const h = buildAuthApp();
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer(OWNER_BEARER),
        body: chatBody(),
      });
      expect(res.status).not.toBe(401);
    });

    it("no bearer → 401 OpenAI envelope", async () => {
      const h = buildAuthApp();
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: chatBody(),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    });

    it("invalid bearer → 401 OpenAI envelope", async () => {
      const h = buildAuthApp();
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: bearer("eqk-nope"),
        body: chatBody(),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    });
  });

  describe("master key unset (enforcement disabled — pre-adoption behavior)", () => {
    it("a tokenless request passes through requireAuth (no 401)", async () => {
      const h = buildAuthApp({ eloquentApiKey: undefined });
      const res = await fetchApp(h.app, ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: chatBody(),
      });
      expect(res.status).not.toBe(401);
    });
  });
});
