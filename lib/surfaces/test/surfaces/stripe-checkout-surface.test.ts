/**
 * @surface stripe_checkout_surface
 * @category standard
 * @artifacts POST /api/checkout
 * @standard_refs Stripe Checkout
 *
 * Tests for the stripe_checkout_surface surface.
 * Ported from eloquentpoll's stripe-checkout-surface.test.ts.
 * Uses the manual registration pattern with configurable resolvePrincipal.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { collectOpenApiPaths, mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { stripeCheckoutSurface } from "../../src/surfaces/stripe_checkout_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp(resolvePrincipal?: () => Promise<Principal>) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(stripeCheckoutSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: resolvePrincipal ?? (async (): Promise<Principal> => ({ kind: "anonymous" })),
  });

  return app;
}

describe("stripe_checkout_surface", () => {
  it("is registered with correct metadata", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find((s: { pattern_id: string }) => s.pattern_id === "stripe_checkout_surface");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("standard");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("POST /api/checkout");
  });

  it("contributes /api/checkout to OpenAPI paths", () => {
    resetSurfaces();
    for (const surface of builtinSurfaces) registerSurface(surface);
    registerSurface(stripeCheckoutSurface);

    const paths = collectOpenApiPaths();
    expect(paths).toHaveProperty("/api/checkout");
    const checkoutPath = paths["/api/checkout"] as Record<string, { tags?: string[] }>;
    expect(checkoutPath).toHaveProperty("post");
    expect(checkoutPath.post.tags).toContain("Payment");
  });

  it("POST /api/checkout returns 401 without authentication", async () => {
    const app = makeApp();
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 500 }),
    });
    expect(res.status).toBe(401);
  });
});
