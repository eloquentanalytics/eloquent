import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("agent_skills_index_surface", () => {
  describe("GET /.well-known/agent-skills/index.json", () => {
    it("returns 200 with skills index", async () => {
      const res = await app.request("/.well-known/agent-skills/index.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("$schema");
      expect(body).toHaveProperty("version");
      expect(body).toHaveProperty("skills");
    });

    it("follows RFC v0.2.0 schema", async () => {
      const res = await app.request("/.well-known/agent-skills/index.json");
      const body = await res.json();
      expect(body.version).toBe("0.2.0");
      expect(Array.isArray(body.skills)).toBe(true);
    });

    it("includes skill entries with required fields", async () => {
      const res = await app.request("/.well-known/agent-skills/index.json");
      const body = await res.json();
      expect(body.skills.length).toBeGreaterThan(0);
      for (const skill of body.skills) {
        expect(skill).toHaveProperty("name");
        expect(skill).toHaveProperty("type");
        expect(skill).toHaveProperty("description");
        expect(skill).toHaveProperty("url");
        expect(skill).toHaveProperty("sha256");
      }
    });

    it("includes prevent-hallucinations skill", async () => {
      const res = await app.request("/.well-known/agent-skills/index.json");
      const body = await res.json();
      const skill = body.skills.find((s: { name: string }) => s.name === "prevent-hallucinations-with-a-poll");
      expect(skill).toBeDefined();
      expect(skill.type).toBe("task");
    });
  });
});
