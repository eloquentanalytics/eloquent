import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("intent_signature_matching", () => {
  describe("GET /api/intents", () => {
    it("returns 200 with intents array", async () => {
      const res = await app.request("/api/intents");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.intents)).toBe(true);
      expect(body.intents.length).toBeGreaterThanOrEqual(4);
    });

    it("each intent has required fields", async () => {
      const res = await app.request("/api/intents");
      const body = await res.json();
      for (const intent of body.intents) {
        expect(intent).toHaveProperty("id");
        expect(intent).toHaveProperty("name");
        expect(intent).toHaveProperty("description");
        expect(intent).toHaveProperty("trigger_phrases");
        expect(intent).toHaveProperty("parameters");
        expect(intent).toHaveProperty("example");
        expect(Array.isArray(intent.trigger_phrases)).toBe(true);
      }
    });

    it("contains compare_options intent", async () => {
      const res = await app.request("/api/intents");
      const body = await res.json();
      const compare = body.intents.find((i: { id: string }) => i.id === "compare_options");
      expect(compare).toBeDefined();
      expect(compare.trigger_phrases).toContain("compare");
    });
  });

  describe("POST /api/intents/match", () => {
    it("matches compare intent for relevant text", async () => {
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "which is better, Python or TypeScript?" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.text).toBe("which is better, Python or TypeScript?");
      expect(Array.isArray(body.matches)).toBe(true);
      expect(body.matches.length).toBeGreaterThan(0);
      expect(body.best_match).toBeDefined();
      expect(body.best_match.intent_id).toBe("compare_options");
    });

    it("returns empty matches for unrelated text", async () => {
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "the weather today is sunny" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.matches).toEqual([]);
      expect(body.best_match).toBeNull();
    });

    it("returns 400 when text is missing", async () => {
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBeTruthy();
    });

    it("matches fact_check intent", async () => {
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "is it true that Rust is memory safe?" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.best_match.intent_id).toBe("fact_check");
    });
  });
});
