/**
 * @surface billing_balance_surface
 * @category standard
 * @artifacts GET /api/balance
 * @standard_refs RFC 7235
 *
 * Tests for the billing_balance_surface.
 * Ported from eloquentpoll's billing-balance-surface.test.ts.
 * Uses the manual registration pattern (resetSurfaces + builtinSurfaces +
 * registerSurface + mountAll). The reference app always resolves to anonymous
 * principal, so GET /api/balance returns 401.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import {
  collectOpenApiPaths,
  mountAll,
  registerSurface,
  resetSurfaces,
} from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { billingBalanceSurface } from "../../src/surfaces/billing_balance_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(billingBalanceSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("billing_balance_surface", () => {
  it("is registered with correct metadata", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find(
      (s: { pattern_id: string }) => s.pattern_id === "billing_balance_surface",
    );
    expect(surface).toBeDefined();
    expect(surface.category).toBe("standard");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("GET /api/balance");
  });

  it("contributes /api/balance to OpenAPI paths", () => {
    resetSurfaces();
    for (const surface of builtinSurfaces) registerSurface(surface);
    registerSurface(billingBalanceSurface);

    const paths = collectOpenApiPaths();
    expect(paths).toHaveProperty("/api/balance");
    expect(paths["/api/balance"]).toHaveProperty("get");
    const getOp = (paths["/api/balance"] as Record<string, { tags?: string[] }>).get;
    expect(getOp.tags).toContain("Payment");
  });

  it("GET /api/balance returns 401 without authentication", async () => {
    const app = makeApp();
    const res = await app.request("/api/balance");
    expect(res.status).toBe(401);
  });
});
