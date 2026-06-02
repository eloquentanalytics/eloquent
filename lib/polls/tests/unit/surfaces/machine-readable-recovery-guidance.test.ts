import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("machine_readable_recovery_guidance", () => {
  describe("GET /api/errors/catalog", () => {
    it("returns 200 with error catalog", async () => {
      const res = await app.request("/api/errors/catalog");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("errors");
      expect(Array.isArray(body.errors)).toBe(true);
    });

    it("contains INSUFFICIENT_BALANCE error with recovery actions", async () => {
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const balanceError = body.errors.find((e: { code: string }) => e.code === "INSUFFICIENT_BALANCE");
      expect(balanceError).toBeDefined();
      expect(balanceError.status).toBe(402);
      expect(balanceError.recovery.actions.length).toBeGreaterThan(0);
    });

    it("contains AUTH_REQUIRED error", async () => {
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const authError = body.errors.find((e: { code: string }) => e.code === "AUTH_REQUIRED");
      expect(authError).toBeDefined();
      expect(authError.status).toBe(401);
    });

    it("all errors follow RFC 9457 Problem Details format", async () => {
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

    it("contains all 5 error types", async () => {
      const res = await app.request("/api/errors/catalog");
      const body = await res.json();
      const codes = body.errors.map((e: { code: string }) => e.code);
      expect(codes).toContain("INSUFFICIENT_BALANCE");
      expect(codes).toContain("AUTH_REQUIRED");
      expect(codes).toContain("VALIDATION_ERROR");
      expect(codes).toContain("RATE_LIMITED");
      expect(codes).toContain("POLL_FAILED");
    });
  });
});
