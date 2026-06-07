/**
 * @surface machine_readable_recovery_guidance
 * @category emerging
 * @artifacts GET /api/errors/catalog
 * @standard_refs RFC 9457
 *
 * Tests for the machine_readable_recovery_guidance surface.
 * Ported from eloquentpoll's machine-readable-recovery-guidance.test.ts.
 * Uses the createReferenceApp pattern; POLL_FAILED generalised to TOOL_FAILED.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { machineReadableRecoveryGuidanceSurface } from "../../src/surfaces/machine_readable_recovery_guidance.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(machineReadableRecoveryGuidanceSurface);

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

describe("machine_readable_recovery_guidance", () => {
  describe("GET /api/errors/catalog", () => {
    it("returns 200 with error catalog", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("errors");
      expect(Array.isArray(body.errors)).toBe(true);
    });

    it("contains INSUFFICIENT_BALANCE error with recovery actions", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const balanceError = body.errors.find((e: { code: string }) => e.code === "INSUFFICIENT_BALANCE");
      expect(balanceError).toBeDefined();
      expect(balanceError.status).toBe(402);
      expect(balanceError.recovery.actions.length).toBeGreaterThan(0);
    });

    it("contains AUTH_REQUIRED error", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const authError = body.errors.find((e: { code: string }) => e.code === "AUTH_REQUIRED");
      expect(authError).toBeDefined();
      expect(authError.status).toBe(401);
    });

    it("all errors follow RFC 9457 Problem Details format (code, type, title, status, detail)", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      for (const err of body.errors) {
        expect(err).toHaveProperty("code");
        expect(err).toHaveProperty("type");
        expect(err).toHaveProperty("title");
        expect(err).toHaveProperty("status");
        expect(err).toHaveProperty("detail");
        expect(typeof err.type).toBe("string");
        expect(typeof err.status).toBe("number");
      }
    });

    it("errors with recovery actions include machine-readable remediation steps", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const errorsWithRecovery = body.errors.filter(
        (e: { recovery?: { actions: unknown[] } }) => e.recovery?.actions?.length,
      );
      expect(errorsWithRecovery.length).toBeGreaterThan(0);
      for (const err of errorsWithRecovery) {
        for (const action of err.recovery.actions) {
          expect(action).toHaveProperty("type");
          expect(action).toHaveProperty("description");
        }
      }
    });

    it("contains standard error types (AUTH_REQUIRED, VALIDATION_ERROR, RATE_LIMITED)", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const codes = body.errors.map((e: { code: string }) => e.code);
      expect(codes).toContain("AUTH_REQUIRED");
      expect(codes).toContain("VALIDATION_ERROR");
      expect(codes).toContain("RATE_LIMITED");
    });

    it("contains all 5 error types including INSUFFICIENT_BALANCE and TOOL_FAILED", async () => {
      const app = makeApp();
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const codes = body.errors.map((e: { code: string }) => e.code);
      expect(codes).toContain("INSUFFICIENT_BALANCE");
      expect(codes).toContain("AUTH_REQUIRED");
      expect(codes).toContain("VALIDATION_ERROR");
      expect(codes).toContain("RATE_LIMITED");
      expect(codes).toContain("TOOL_FAILED");
    });
  });
});
