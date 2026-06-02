import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("a2a_delegation_surface", () => {
  describe("GET /.well-known/agent.json", () => {
    it("returns 200 with agent card", async () => {
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.name).toBe("Eloquent Poll");
      expect(body.version).toBe("1.0.0");
    });

    it("includes capabilities and authentication", async () => {
      const res = await app.request("/.well-known/agent.json");
      const body = await res.json();
      expect(body.capabilities).toHaveProperty("streaming");
      expect(body.capabilities).toHaveProperty("pushNotifications");
      expect(body.authentication.schemes).toContain("bearer");
    });

    it("includes skills with poll_question", async () => {
      const res = await app.request("/.well-known/agent.json");
      const body = await res.json();
      expect(body.skills).toBeInstanceOf(Array);
      expect(body.skills.length).toBeGreaterThan(0);
      const pollSkill = body.skills.find((s: { id: string }) => s.id === "poll_question");
      expect(pollSkill).toBeDefined();
      expect(pollSkill.name).toBe("Poll Question");
    });
  });

  describe("POST /api/a2a/tasks/send", () => {
    it("returns 401 without auth", async () => {
      const res = await app.request("/api/a2a/tasks/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "test-1", message: { parts: [{ type: "text", text: "{}" }] } }),
      });
      expect(res.status).toBe(401);
    });
  });
});
