/**
 * @surface siwe_wallet_auth_surface
 * @category emerging
 * @artifacts GET /api/wallet/challenge, POST /api/wallet/verify, POST /api/wallet/revoke-key, POST /api/wallet/rotate-key
 * @standard_refs SIWE / EIP-4361
 *
 * Tests for the siwe_wallet_auth_surface.
 *
 * The surface is now a thin dispatcher across four routes: each route forwards
 * its request body (or query parameter, for the challenge GET) to one of four
 * wallet_* tools and renders the handler's result verbatim. There is no
 * client-side validation in the surface — address shape, signature
 * verification, nonce expiry, and key lookup all live on the host handlers.
 *
 * Like x402_deposit, this surface supports an envelope contract: a handler can
 * return either a plain body (rendered as 200) or an envelope
 * `{ status?, body?, headers? }` to drive precise non-200 codes (400 on
 * malformed input, 401 on signature failure, 404 on missing key/wallet).
 *
 * Because every test in this file explicitly registers siweWalletAuthSurface,
 * every backend used here must expose handlers for all four wallet_* tools —
 * the registry's fail-fast check in mountAll requires it.
 *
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
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { siweWalletAuthSurface } from "../../src/surfaces/siwe_wallet_auth_surface.js";
import type { Backend, Principal, RequestContext, ToolCall } from "../../src/types.js";

type StubFn = (call: ToolCall, ctx: RequestContext) => unknown | Promise<unknown>;

interface Stubs {
  challenge?: StubFn;
  verify?: StubFn;
  revoke?: StubFn;
  rotate?: StubFn;
}

function makeApp(stubs: Stubs = {}) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(siweWalletAuthSurface);

  const calls: Record<string, ToolCall[]> = {
    wallet_challenge: [],
    wallet_verify: [],
    wallet_revoke_key: [],
    wallet_rotate_key: [],
  };

  const defaultStub: StubFn = () => ({ ok: true });
  const backend: Backend = {
    handlers: {
      wallet_challenge: async (call, ctx) => {
        calls.wallet_challenge.push(call);
        return (stubs.challenge ?? defaultStub)(call, ctx);
      },
      wallet_verify: async (call, ctx) => {
        calls.wallet_verify.push(call);
        return (stubs.verify ?? defaultStub)(call, ctx);
      },
      wallet_revoke_key: async (call, ctx) => {
        calls.wallet_revoke_key.push(call);
        return (stubs.revoke ?? defaultStub)(call, ctx);
      },
      wallet_rotate_key: async (call, ctx) => {
        calls.wallet_rotate_key.push(call);
        return (stubs.rotate ?? defaultStub)(call, ctx);
      },
    },
    descriptors: {
      wallet_challenge: {
        name: "wallet_challenge",
        description: "Test stub for wallet_challenge.",
        inputSchema: { type: "object" },
      },
      wallet_verify: {
        name: "wallet_verify",
        description: "Test stub for wallet_verify.",
        inputSchema: { type: "object" },
      },
      wallet_revoke_key: {
        name: "wallet_revoke_key",
        description: "Test stub for wallet_revoke_key.",
        inputSchema: { type: "object" },
      },
      wallet_rotate_key: {
        name: "wallet_rotate_key",
        description: "Test stub for wallet_rotate_key.",
        inputSchema: { type: "object" },
      },
    },
  };

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));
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

  return { app, calls };
}

describe("siwe_wallet_auth_surface", () => {
  it("is registered with correct metadata", async () => {
    const { app } = makeApp();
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
    const { app } = makeApp();
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/wallet/challenge");
    expect(spec.paths).toHaveProperty("/api/wallet/verify");
    expect(spec.paths).toHaveProperty("/api/wallet/revoke-key");
    expect(spec.paths).toHaveProperty("/api/wallet/rotate-key");
    expect(spec.paths["/api/wallet/challenge"].get.tags).toContain("Payment");
  });

  // ---- wallet_challenge ----

  it("GET /api/wallet/challenge dispatches wallet_challenge with the address query arg", async () => {
    const { app, calls } = makeApp({
      challenge: () => ({ message: "msg", nonce: "n1" }),
    });
    const res = await app.request("/api/wallet/challenge?address=0xabc");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "msg", nonce: "n1" });
    expect(calls.wallet_challenge).toHaveLength(1);
    const call = calls.wallet_challenge[0];
    expect(call.tool).toBe("wallet_challenge");
    expect(call.surface_id).toBe("siwe_wallet_auth_surface");
    const args = call.args as Record<string, unknown>;
    expect(args.address).toBe("0xabc");
  });

  it("GET /api/wallet/challenge dispatches with empty address when query param is absent", async () => {
    const { app, calls } = makeApp({
      challenge: () => ({ message: "x", nonce: "y" }),
    });
    const res = await app.request("/api/wallet/challenge");
    expect(res.status).toBe(200);
    expect(calls.wallet_challenge).toHaveLength(1);
    const args = calls.wallet_challenge[0].args as Record<string, unknown>;
    expect(args.address).toBe("");
  });

  it("GET /api/wallet/challenge translates handler envelope into HTTP 400", async () => {
    const { app } = makeApp({
      challenge: () => ({ status: 400, body: { error: "invalid address" } }),
    });
    const res = await app.request("/api/wallet/challenge?address=nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid address" });
  });

  // ---- wallet_verify ----

  it("POST /api/wallet/verify dispatches wallet_verify with body verbatim", async () => {
    const { app, calls } = makeApp({
      verify: () => ({
        address: "0xabc",
        user_id: "u-1",
        is_new_user: true,
        api_key: "eqk-secret",
      }),
    });
    const res = await app.request("/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "s" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      address: "0xabc",
      user_id: "u-1",
      is_new_user: true,
      api_key: "eqk-secret",
    });
    expect(calls.wallet_verify).toHaveLength(1);
    const args = calls.wallet_verify[0].args as Record<string, unknown>;
    expect(args.message).toBe("m");
    expect(args.signature).toBe("s");
  });

  it("POST /api/wallet/verify dispatches with empty args on malformed body", async () => {
    const { app, calls } = makeApp({
      verify: () => ({ status: 400, body: { error: "message and signature required" } }),
    });
    const res = await app.request("/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "message and signature required" });
    expect(calls.wallet_verify).toHaveLength(1);
    expect(calls.wallet_verify[0].args).toEqual({});
  });

  it("POST /api/wallet/verify translates handler envelope into HTTP 401", async () => {
    const { app } = makeApp({
      verify: () => ({ status: 401, body: { error: "Invalid signature" } }),
    });
    const res = await app.request("/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "bad" }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid signature" });
  });

  // ---- wallet_revoke_key ----

  it("POST /api/wallet/revoke-key dispatches wallet_revoke_key with body verbatim", async () => {
    const { app, calls } = makeApp({
      revoke: () => ({ revoked: true, key_id: "k-1" }),
    });
    const res = await app.request("/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "s", key_id: "k-1" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true, key_id: "k-1" });
    expect(calls.wallet_revoke_key).toHaveLength(1);
    const args = calls.wallet_revoke_key[0].args as Record<string, unknown>;
    expect(args.message).toBe("m");
    expect(args.signature).toBe("s");
    expect(args.key_id).toBe("k-1");
  });

  it("POST /api/wallet/revoke-key translates handler envelope into HTTP 404", async () => {
    const { app } = makeApp({
      revoke: () => ({ status: 404, body: { error: "key not found" } }),
    });
    const res = await app.request("/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "s", key_id: "missing" }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "key not found" });
  });

  // ---- wallet_rotate_key ----

  it("POST /api/wallet/rotate-key dispatches wallet_rotate_key with body verbatim", async () => {
    const rotated = {
      revoked_count: 2,
      api_key: "eqk-newsecret",
      key_id: "k-new",
      key_prefix: "eqk-",
      warning: "Store this key immediately — it will not be shown again.",
    };
    const { app, calls } = makeApp({
      rotate: () => rotated,
    });
    const res = await app.request("/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "s" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(rotated);
    expect(calls.wallet_rotate_key).toHaveLength(1);
    const args = calls.wallet_rotate_key[0].args as Record<string, unknown>;
    expect(args.message).toBe("m");
    expect(args.signature).toBe("s");
  });

  it("POST /api/wallet/rotate-key translates handler envelope into HTTP 401", async () => {
    const { app } = makeApp({
      rotate: () => ({ status: 401, body: { error: "Invalid signature" } }),
    });
    const res = await app.request("/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "bad" }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid signature" });
  });
});
