/**
 * @surface x402_deposit_surface
 * @category emerging
 * @artifacts POST /api/deposit
 * @standard_refs x402
 *
 * Tests for the x402_deposit_surface.
 * Ported from eloquentpoll's x402-deposit-surface.test.ts.
 * Uses the manual registration pattern (registerSurface + mountAll).
 * /api/openapi.json is wired directly on the Hono app via collectOpenApiPaths()
 * because eloquentsurfaces does not ship an OpenAPI-serving surface; the
 * endpoint is provided by the host application in real deployments.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { collectOpenApiPaths, mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { x402DepositSurface } from "../../src/surfaces/x402_deposit_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(x402DepositSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  // Wire the OpenAPI spec endpoint directly — eloquentsurfaces does not ship an
  // OpenAPI-serving surface; host apps provide this in their own layer.
  app.get("/api/openapi.json", (c) => {
    return c.json({
      openapi: "3.0.0",
      info: { title: "Test Service", version: "1.0.0" },
      paths: collectOpenApiPaths(),
    });
  });

  return app;
}

describe("x402_deposit_surface", () => {
  it("is registered with correct metadata", async () => {
    const app = makeApp();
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
    const app = makeApp();
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/deposit");
    expect(spec.paths["/api/deposit"]).toHaveProperty("post");
    expect(spec.paths["/api/deposit"].post.tags).toContain("Payment");
  });

  it("POST /api/deposit returns 400 without body", async () => {
    const app = makeApp();
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
