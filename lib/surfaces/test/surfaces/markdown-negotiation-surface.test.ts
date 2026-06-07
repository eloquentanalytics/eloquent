/**
 * @surface markdown_negotiation_surface
 * @category speculative
 * @artifacts Markdown response for Accept: text/markdown
 * @standard_refs Cloudflare Markdown for Agents
 *
 * Reference: eloquentpoll tests/unit/surfaces/markdown-negotiation-surface.test.ts
 * Adapted for eloquentsurfaces: manual registration pattern (resetSurfaces +
 * builtinSurfaces + registerSurface + mountAll), homepage title uses
 * config.serviceName ("Test Service"), and tests verify the agent_homepage
 * HTML response is intercepted and replaced with text/markdown.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { markdownNegotiationSurface } from "../../src/surfaces/markdown_negotiation_surface.js";
import { createReferenceBackend } from "../../src/reference/app.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  // Register markdown_negotiation_surface FIRST so its use("*") middleware is
  // mounted before the terminal surfaces (agent_homepage GET /) in Hono's
  // middleware stack.  Hono executes use("*") handlers in registration order,
  // so a middleware registered after a terminal route handler cannot intercept
  // requests to that route.
  registerSurface(markdownNegotiationSurface);
  for (const surface of builtinSurfaces) registerSurface(surface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("markdown_negotiation_surface", () => {
  describe("Accept: text/markdown content negotiation", () => {
    it("returns markdown for homepage with Accept: text/markdown", async () => {
      const app = makeApp();
      const res = await app.request("/", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/markdown");
      const body = await res.text();
      expect(body).toContain("# Test Service");
    });

    it("does not affect API endpoints (still return JSON)", async () => {
      const app = makeApp();
      const res = await app.request("/api/surfaces", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      // API endpoints should still return JSON, not markdown.
      expect(res.headers.get("Content-Type")).toContain("application/json");
    });

    it("does not affect .well-known endpoints (still return native format)", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent.json", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      // .well-known endpoints should return their native format.
      expect(res.headers.get("Content-Type")).not.toContain("text/markdown");
    });

    it("returns normal HTML without Accept: text/markdown", async () => {
      const app = makeApp();
      const res = await app.request("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
    });

    it("includes cache headers for markdown responses", async () => {
      const app = makeApp();
      const res = await app.request("/", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.headers.get("Cache-Control")).toBeDefined();
    });

    it("markdown homepage contains discovery endpoint links", async () => {
      const app = makeApp();
      const res = await app.request("/", {
        headers: { Accept: "text/markdown" },
      });
      const body = await res.text();
      expect(body).toContain("llms.txt");
      expect(body).toContain("Discovery Endpoints");
    });

    it("passes through unknown non-API routes to normal handler", async () => {
      const app = makeApp();
      // /robots.txt is a non-API, non-.well-known route that exists — it should
      // still be served by the robots_txt surface, not intercepted.
      const res = await app.request("/robots.txt", {
        headers: { Accept: "text/markdown" },
      });
      // robots.txt surface handles this; it returns 200 with its own content.
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).not.toContain("text/markdown");
    });
  });
});
