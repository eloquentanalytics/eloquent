/**
 * @surface web_bot_auth_surface
 * @category speculative
 * @artifacts Middleware: Bot signature verification, Response header: X-Bot-Verified, GET /api/bot-auth/verify
 * @standard_refs Web Bot Authentication (Experimental)
 *
 * Tests for the web_bot_auth_surface surface.
 * Ported from eloquentpoll's web-bot-auth-surface.test.ts.
 * Uses the manual registration pattern with registerSurface/resetSurfaces.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { webBotAuthSurface } from "../../src/surfaces/web_bot_auth_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(webBotAuthSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("web_bot_auth_surface", () => {
  describe("GET /api/bot-auth/verify", () => {
    it("returns verification status without headers", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("verified");
      expect(body.verified).toBe(false);
      expect(body).toHaveProperty("identity");
      expect(body.identity).toBeNull();
    });

    it("includes headers_received status", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify");
      const body = await res.json();
      expect(body).toHaveProperty("headers_received");
      expect(body.headers_received.signature).toBe("missing");
      expect(body.headers_received.keyId).toBe("missing");
      expect(body.headers_received.timestamp).toBe("missing");
    });

    it("detects bot signature headers when present", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify", {
        headers: {
          "X-Bot-Signature": "test-signature",
          "X-Bot-KeyId": "test-key-id",
          "X-Request-Timestamp": new Date().toISOString(),
        },
      });
      const body = await res.json();
      expect(body.headers_received.signature).toBe("present");
      expect(body.headers_received.keyId).toBe("present");
      expect(body.headers_received.timestamp).toBe("present");
    });

    it("detects Google Verified Bot token", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify", {
        headers: {
          "X-Crawler-Verification": "google-token",
        },
      });
      const body = await res.json();
      expect(body.headers_received.google_token).toBe("present");
    });

    it("includes helpful message for unverified requests", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify");
      const body = await res.json();
      expect(body).toHaveProperty("message");
      expect(body.message).toContain("No valid bot signature detected");
      expect(body.message).toContain("X-Bot-Signature");
    });
  });

  describe("Bot signature verification middleware", () => {
    it("processes requests without bot headers normally", async () => {
      const app = makeApp();
      const res = await app.request("/api/surfaces");
      expect(res.status).toBe(200);
      // Should not have bot verification headers
      expect(res.headers.get("X-Bot-Verified")).toBeNull();
    });

    it("does not add verification headers for unsigned requests", async () => {
      const app = makeApp();
      const res = await app.request("/api/bot-auth/verify", {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1)",
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Bot-Verified")).toBeNull();
    });

    // Note: In production with real signature verification implemented,
    // these tests would verify actual signature validation
  });
});
