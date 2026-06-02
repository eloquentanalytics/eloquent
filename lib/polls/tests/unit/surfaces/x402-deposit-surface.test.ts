import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("x402_deposit_surface", () => {
  it("is registered with correct metadata", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find((s: { pattern_id: string }) => s.pattern_id === "x402_deposit_surface");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("emerging");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("POST /api/deposit");
  });

  it("contributes /api/deposit to OpenAPI spec", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/deposit");
    expect(spec.paths["/api/deposit"]).toHaveProperty("post");
    expect(spec.paths["/api/deposit"].post.tags).toContain("Payment");
  });

  it("POST /api/deposit returns 400 without body", async () => {
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
