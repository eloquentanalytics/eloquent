import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("behavioral_profile_risk_posture", () => {
  describe("GET /api/profiles", () => {
    it("returns 200 with profiles", async () => {
      const res = await app.request("/api/profiles");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.profiles)).toBe(true);
      expect(body.profiles.length).toBe(3);
    });

    it("contains conservative, balanced, and quick profiles", async () => {
      const res = await app.request("/api/profiles");
      const body = await res.json();
      const ids = body.profiles.map((p: { id: string }) => p.id);
      expect(ids).toContain("conservative");
      expect(ids).toContain("balanced");
      expect(ids).toContain("quick");
    });

    it("each profile has required fields", async () => {
      const res = await app.request("/api/profiles");
      const body = await res.json();
      for (const profile of body.profiles) {
        expect(profile).toHaveProperty("id");
        expect(profile).toHaveProperty("name");
        expect(profile).toHaveProperty("description");
        expect(profile).toHaveProperty("preset");
        expect(profile).toHaveProperty("confidence_threshold");
        expect(profile).toHaveProperty("max_cost_usd");
        expect(typeof profile.confidence_threshold).toBe("number");
        expect(typeof profile.max_cost_usd).toBe("number");
      }
    });

    it("conservative profile has highest cost and threshold", async () => {
      const res = await app.request("/api/profiles");
      const body = await res.json();
      const conservative = body.profiles.find((p: { id: string }) => p.id === "conservative");
      const quick = body.profiles.find((p: { id: string }) => p.id === "quick");
      expect(conservative.confidence_threshold).toBeGreaterThan(quick.confidence_threshold);
      expect(conservative.max_cost_usd).toBeGreaterThan(quick.max_cost_usd);
    });

    it("includes usage instructions", async () => {
      const res = await app.request("/api/profiles");
      const body = await res.json();
      expect(body).toHaveProperty("usage");
      expect(body.usage).toContain("profile");
    });
  });
});
