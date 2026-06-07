/**
 * @surface x402_deposit_surface
 * @category emerging
 * @artifacts POST /api/deposit
 * @standard_refs x402
 *
 * Tests for the x402_deposit_surface.
 *
 * The surface is now a thin dispatcher: it forwards the request body to the
 * `process_x402_deposit` tool (with `x_payment_header` merged in) and returns
 * the handler's result verbatim. There is no client-side amount validation
 * and no 402 generation in the library — those responsibilities live on the
 * host's `process_x402_deposit` handler.
 *
 * Because every test in this file explicitly registers x402DepositSurface,
 * every backend used here must expose a `process_x402_deposit` handler — the
 * registry's fail-fast check in mountAll requires it.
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
import { x402DepositSurface } from "../../src/surfaces/x402_deposit_surface.js";
import type { Backend, Principal, RequestContext, ToolCall } from "../../src/types.js";

type StubFn = (call: ToolCall, ctx: RequestContext) => unknown | Promise<unknown>;

function makeApp(stub: StubFn = () => ({ ok: true })) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(x402DepositSurface);

  const calls: ToolCall[] = [];
  const backend: Backend = {
    handlers: {
      process_x402_deposit: async (call, ctx) => {
        calls.push(call);
        return stub(call, ctx);
      },
    },
    descriptors: {
      process_x402_deposit: {
        name: "process_x402_deposit",
        description: "Test stub for process_x402_deposit.",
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

describe("x402_deposit_surface", () => {
  it("is registered with correct metadata", async () => {
    const { app } = makeApp();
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
    const { app } = makeApp();
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/deposit");
    expect(spec.paths["/api/deposit"]).toHaveProperty("post");
    expect(spec.paths["/api/deposit"].post.tags).toContain("Payment");
  });

  it("dispatches process_x402_deposit with x_payment_header=null when no X-Payment header", async () => {
    const { app, calls } = makeApp((_call) => ({ deposit_id: "dep_no_header" }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deposit_id: "dep_no_header" });
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe("process_x402_deposit");
    const args = calls[0].args as Record<string, unknown>;
    expect(args.amount_usd).toBe(5);
    expect(args.x_payment_header).toBeNull();
  });

  it("dispatches process_x402_deposit with x_payment_header set from X-Payment header", async () => {
    const { app, calls } = makeApp(() => ({ ok: true }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Payment": "foo" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    const args = calls[0].args as Record<string, unknown>;
    expect(args.amount_usd).toBe(5);
    expect(args.x_payment_header).toBe("foo");
  });

  it("dispatches with empty body — no client-side amount validation", async () => {
    const { app, calls } = makeApp(() => ({ accepted: true }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: true });
    expect(calls).toHaveLength(1);
    const args = calls[0].args as Record<string, unknown>;
    expect(args.x_payment_header).toBeNull();
  });

  it("returns the handler's result verbatim", async () => {
    const payload = { deposit_id: "dep_123", amount_cents: 500 };
    const { app } = makeApp(() => payload);
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
  });

  it("translates handler envelope into HTTP 402 paywall challenge", async () => {
    const challengeBody = {
      x402Version: 1,
      error: "Payment required",
      accepts: [{ scheme: "exact", network: "base" }],
    };
    const { app } = makeApp(() => ({
      status: 402,
      body: challengeBody,
      headers: {},
    }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(402);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    expect(await res.json()).toEqual(challengeBody);
  });

  it("translates handler envelope into HTTP 200 with X-Payment-Response header on settle", async () => {
    const settledBody = { deposited_cents: 500, tx_hash: "0xabc" };
    const { app } = makeApp(() => ({
      status: 200,
      body: settledBody,
      headers: { "X-Payment-Response": "encoded-blob" },
    }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Payment": "proof" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Payment-Response")).toBe("encoded-blob");
    expect(await res.json()).toEqual(settledBody);
  });

  it("translates handler envelope into HTTP 502 on facilitator failure", async () => {
    const failBody = { error: "x402 settle failed" };
    const { app } = makeApp(() => ({ status: 502, body: failBody }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Payment": "proof" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual(failBody);
  });

  it("plain object body without envelope keys still resolves to 200", async () => {
    const { app } = makeApp(() => ({ ok: true }));
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("plain object containing a `body` field but other non-envelope keys is treated as plain body (200)", async () => {
    const payload = { body: "nested", other: "field" };
    const { app } = makeApp(() => payload);
    const res = await app.request("/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 5 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
  });
});
