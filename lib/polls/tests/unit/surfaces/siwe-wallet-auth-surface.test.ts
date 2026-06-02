import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("siwe_wallet_auth_surface", () => {
  it("is registered with correct metadata", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find((s: { pattern_id: string }) => s.pattern_id === "siwe_wallet_auth_surface");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("emerging");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("GET /api/wallet/challenge");
    expect(surface.artifacts).toContain("POST /api/wallet/verify");
    expect(surface.artifacts).toContain("POST /api/wallet/revoke-key");
    expect(surface.artifacts).toContain("POST /api/wallet/rotate-key");
  });

  it("contributes all 4 wallet paths to OpenAPI spec", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/wallet/challenge");
    expect(spec.paths).toHaveProperty("/api/wallet/verify");
    expect(spec.paths).toHaveProperty("/api/wallet/revoke-key");
    expect(spec.paths).toHaveProperty("/api/wallet/rotate-key");
    expect(spec.paths["/api/wallet/challenge"].get.tags).toContain("Payment");
  });

  it("GET /api/wallet/challenge returns 400 without address", async () => {
    const res = await app.request("/api/wallet/challenge");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("address query parameter required");
  });

  it("POST /api/wallet/verify returns 400 without body", async () => {
    const res = await app.request("/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
