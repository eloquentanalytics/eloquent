/**
 * @surface
 * pattern_id: zero_context_invocation
 * category: speculative
 * user_types: [coding_agent]
 * description: "Minimal-input invocation endpoint accepting shorthand formats for zero-context tool invocation without auth or session"
 * user_story: "As a low-context agent, I POST /api/invoke with just a tool name and arguments — no auth, no prior session — and get back a structured result with an invocation_id and result_url in a single round-trip."
 * artifacts: ["POST /api/invoke"]
 * detection_rule: "POST request to /api/invoke with shorthand body (tool + args, or bare question+options) and no Authorization header or session cookie"
 *
 * @tools
 * (none — this is a declaration-only surface; no backend handler is mounted)
 *
 * Reference: eloquentpoll tests/unit/surfaces/zero-context-invocation.test.ts
 * Adapted for eloquentsurfaces: manual registration pattern, all vi.mock /
 * DB / auth helpers / E2E_TEST_MODE stripped. Since this surface is
 * declaration-only the tests verify metadata registration, not HTTP behaviour.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { registerSurface, resetSurfaces, listSurfaces } from "../../src/registry.js";
import { zeroContextInvocationSurface } from "../../src/surfaces/zero_context_invocation.js";

beforeEach(() => {
  resetSurfaces();
  registerSurface(zeroContextInvocationSurface);
});

describe("zero_context_invocation", () => {
  describe("surface registration", () => {
    it("is registered with the correct pattern_id", () => {
      const surfaces = listSurfaces();
      const ids = surfaces.map((s) => s.pattern_id);
      expect(ids).toContain("zero_context_invocation");
    });

    it("has category speculative", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.category).toBe("speculative");
    });

    it("targets coding_agent user type", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.user_types).toContain("coding_agent");
    });

    it("documents POST /api/invoke as its artifact", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.artifacts).toContain("POST /api/invoke");
    });

    it("has a non-empty description", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.description.length).toBeGreaterThan(0);
    });

    it("has a non-empty user_story referencing POST /api/invoke", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.user_story.length).toBeGreaterThan(0);
      expect(surface!.user_story).toContain("/api/invoke");
    });

    it("has a detection_rule that mentions /api/invoke", () => {
      const surfaces = listSurfaces();
      const surface = surfaces.find((s) => s.pattern_id === "zero_context_invocation");
      expect(surface).toBeDefined();
      expect(surface!.detection_rule).toContain("/api/invoke");
    });

    it("is declaration-only — surface has no mount function", () => {
      expect(zeroContextInvocationSurface.mount).toBeUndefined();
    });

    it("is declaration-only — surface has no openapi block", () => {
      expect(zeroContextInvocationSurface.openapi).toBeUndefined();
    });
  });
});
