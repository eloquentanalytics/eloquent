/**
 * @surface siwe_wallet_auth_surface
 * @category emerging
 * @artifacts GET /api/wallet/challenge, POST /api/wallet/verify, POST /api/wallet/revoke-key, POST /api/wallet/rotate-key
 * @standard_refs SIWE / EIP-4361
 *
 * Tests for the siwe_wallet_auth_surface surface.
 * Ported from eloquentpoll's siwe-wallet-auth-surface.test.ts.
 * Uses the manual registration pattern (registerSurface + mountAll) so the
 * surface under test is the only non-builtin surface wired into the app.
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
import { siweWalletAuthSurface } from "../../src/surfaces/siwe_wallet_auth_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(siweWalletAuthSurface);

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

describe("siwe_wallet_auth_surface", () => {
  it("is registered with correct metadata", async () => {
    const app = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find(
      (s: { pattern_id: string }) => s.pattern_id === "siwe_wallet_auth_surface",
    );
    expect(surface).toBeDefined();
    expect(surface.category).toBe("emerging");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("GET /api/wallet/challenge");
    expect(surface.artifacts).toContain("POST /api/wallet/verify");
    expect(surface.artifacts).toContain("POST /api/wallet/revoke-key");
    expect(surface.artifacts).toContain("POST /api/wallet/rotate-key");
  });

  it("contributes all 4 wallet paths to OpenAPI spec", async () => {
    const app = makeApp();
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/wallet/challenge");
    expect(spec.paths).toHaveProperty("/api/wallet/verify");
    expect(spec.paths).toHaveProperty("/api/wallet/revoke-key");
    expect(spec.paths).toHaveProperty("/api/wallet/rotate-key");
    expect(spec.paths["/api/wallet/challenge"].get.tags).toContain("Payment");
  });

  it("GET /api/wallet/challenge returns 400 without address", async () => {
    const app = makeApp();
    const res = await app.request("/api/wallet/challenge");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("address query parameter required");
  });

  it("POST /api/wallet/verify returns 400 without body", async () => {
    const app = makeApp();
    const res = await app.request("/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
