/**
 * @surface
 * pattern_id: free_unauthenticated_invocation
 * category: speculative
 * user_types: [coding_agent]
 * description: "Anonymous agents invoke free-tier tools without authentication using open-weight models with tighter input limits"
 * user_story: "As an unauthenticated agent, I POST /api/invoke without credentials and get a free-tier tool result using open-weight models, tighter validation limits (question: 1000 chars, options: 50 chars, max 5 options), and zero cost, so I can evaluate the service before creating an account."
 * artifacts: ["POST /api/invoke (unauthenticated)"]
 * detection_rule: "POST /api/invoke without Authorization header"
 *
 * @tools
 * (none — this is a declaration-only surface; route ownership belongs to the host application)
 *
 * @openapi
 * /api/invoke (free):
 *   post:
 *     operationId: invokeFree
 *     summary: Free invocation (no auth)
 *     tags: [Invocation]
 *     security: []
 *
 * Ported from eloquentpoll tests/unit/surfaces/free-unauthenticated-quick-poll.test.ts.
 * Heavy vi.mock calls (runPoll, stripe, registry, DB imports, anonymous user cache),
 * integration-style HTTP assertions, and DB cleanup in beforeEach have all been
 * removed. This surface is declaration-only so tests verify metadata registration
 * only, using the manual registration pattern.
 */

import { describe, it, expect } from "vitest";
import { registerSurface, resetSurfaces, listSurfaces } from "../../src/registry.js";
import { freeUnauthenticatedInvocationSurface } from "../../src/surfaces/free_unauthenticated_invocation.js";

function registerOnce() {
  resetSurfaces();
  registerSurface(freeUnauthenticatedInvocationSurface);
}

describe("free_unauthenticated_invocation", () => {
  it("is registered with the correct pattern_id", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const ids = surfaces.map((s) => s.pattern_id);
    expect(ids).toContain("free_unauthenticated_invocation");
  });

  it("has category speculative", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const surface = surfaces.find((s) => s.pattern_id === "free_unauthenticated_invocation");
    expect(surface).toBeDefined();
    expect(surface!.category).toBe("speculative");
  });

  it("targets coding_agent user type", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const surface = surfaces.find((s) => s.pattern_id === "free_unauthenticated_invocation");
    expect(surface).toBeDefined();
    expect(surface!.user_types).toContain("coding_agent");
  });

  it("documents POST /api/invoke (unauthenticated) as an artifact", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const surface = surfaces.find((s) => s.pattern_id === "free_unauthenticated_invocation");
    expect(surface).toBeDefined();
    expect(surface!.artifacts.some((a) => a.includes("/api/invoke"))).toBe(true);
  });

  it("detection_rule references missing Authorization header", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const surface = surfaces.find((s) => s.pattern_id === "free_unauthenticated_invocation");
    expect(surface).toBeDefined();
    expect(surface!.detection_rule).toMatch(/Authorization/i);
  });

  it("has a non-empty description and user_story", () => {
    registerOnce();
    const surfaces = listSurfaces();
    const surface = surfaces.find((s) => s.pattern_id === "free_unauthenticated_invocation");
    expect(surface).toBeDefined();
    expect(surface!.description.length).toBeGreaterThan(0);
    expect(surface!.user_story.length).toBeGreaterThan(0);
  });

  it("is a declaration-only surface with no mount function", () => {
    const reg = freeUnauthenticatedInvocationSurface;
    expect(reg.mount).toBeUndefined();
  });

  it("carries openapi definition for POST /api/invoke free path", () => {
    const reg = freeUnauthenticatedInvocationSurface;
    expect(reg.openapi).toBeDefined();
    const paths = Object.keys(reg.openapi!);
    expect(paths.some((p) => p.includes("/api/invoke"))).toBe(true);
  });

  it("openapi definition has security: [] (no auth required)", () => {
    const reg = freeUnauthenticatedInvocationSurface;
    const pathObj = reg.openapi!["/api/invoke (free)"] as {
      post: { security: unknown[] };
    };
    expect(Array.isArray(pathObj.post.security)).toBe(true);
    expect(pathObj.post.security).toHaveLength(0);
  });

  it("openapi response documents cost as always 0", () => {
    const reg = freeUnauthenticatedInvocationSurface;
    const pathObj = reg.openapi!["/api/invoke (free)"] as {
      post: {
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  properties: { cost: { description: string } };
                };
              };
            };
          };
        };
      };
    };
    const costDesc =
      pathObj.post.responses["200"].content["application/json"].schema.properties.cost.description;
    expect(costDesc).toMatch(/0/);
  });
});
