/**
 * @surface agent_skills_index_surface
 * @category emerging
 * @artifacts GET /.well-known/agent-skills/index.json
 * @standard_refs Agent Skills Discovery RFC v0.2.0
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { createReferenceBackend } from "../../src/reference/app.js";
import { agentSkillsIndexSurface } from "../../src/surfaces/agent_skills_index_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(agentSkillsIndexSurface);

  const app = new Hono();
  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("agent_skills_index_surface", () => {
  describe("GET /.well-known/agent-skills/index.json", () => {
    it("returns 200 with skills index", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent-skills/index.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("$schema");
      expect(body).toHaveProperty("version");
      expect(body).toHaveProperty("skills");
    });

    it("follows RFC v0.2.0 schema", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent-skills/index.json");
      const body = await res.json();
      expect(body.version).toBe("0.2.0");
      expect(Array.isArray(body.skills)).toBe(true);
    });

    it("includes skill entries with required fields", async () => {
      const app = makeApp();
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

    it("includes skills derived from registered tools", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent-skills/index.json");
      const body = await res.json();
      const skillNames = body.skills.map((s: { name: string }) => s.name);
      expect(skillNames).toContain("mirror");
    });
  });
});
