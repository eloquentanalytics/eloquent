/**
 * @surface stripe_checkout_surface
 * @category standard
 * @artifacts POST /api/checkout
 * @standard_refs Stripe Checkout
 *
 * Tests for the stripe_checkout_surface.
 *
 * The surface is now a thin dispatcher: when the principal is authenticated,
 * it forwards the JSON body to the host's `create_checkout_session` tool and
 * returns the handler's result verbatim. When the principal is anonymous,
 * the surface short-circuits with 401 BEFORE dispatching — that auth check
 * remains a surface-level concern (the account-side adapter merges
 * `specialistId` from the principal, so we cannot let an anonymous call reach
 * the handler).
 *
 * Body validation (e.g. `amount_cents` range) belongs to the handler, NOT the
 * surface — the surface dispatches whatever JSON arrived so the handler can
 * decide how to validate and what error shape to return.
 *
 * Because every test in this file explicitly registers stripeCheckoutSurface,
 * every backend used here must expose a `create_checkout_session` handler —
 * the registry's fail-fast check in mountAll requires it.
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
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { stripeCheckoutSurface } from "../../src/surfaces/stripe_checkout_surface.js";
import type { Backend, Principal, RequestContext, ToolCall } from "../../src/types.js";

type StubFn = (call: ToolCall, ctx: RequestContext) => unknown | Promise<unknown>;

function makeApp(
  stub: StubFn = () => ({ url: "https://checkout.stripe.com/c/cs_test_default", session_id: "cs_test_default" }),
  resolvePrincipal?: () => Promise<Principal>,
) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(stripeCheckoutSurface);

  const calls: ToolCall[] = [];
  const backend: Backend = {
    handlers: {
      create_checkout_session: async (call, ctx) => {
        calls.push(call);
        return stub(call, ctx);
      },
    },
    descriptors: {
      create_checkout_session: {
        name: "create_checkout_session",
        description: "Test stub for create_checkout_session.",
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
    resolvePrincipal: resolvePrincipal ?? (async (): Promise<Principal> => ({ kind: "anonymous" })),
  });
  return { app, calls };
}

describe("stripe_checkout_surface", () => {
  it("is registered with correct metadata", async () => {
    const { app } = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find(
      (s: { pattern_id: string }) => s.pattern_id === "stripe_checkout_surface",
    );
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

  it("POST /api/checkout returns 401 without authentication and does NOT dispatch", async () => {
    const { app, calls } = makeApp();
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 500 }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
    expect(calls).toHaveLength(0);
  });

  it("dispatches create_checkout_session when authenticated", async () => {
    const { app, calls } = makeApp(
      () => ({ url: "https://checkout.stripe.com/c/cs_test_abc", session_id: "cs_test_abc" }),
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-1" }),
    );
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe("create_checkout_session");
    const args = calls[0].args as Record<string, unknown>;
    expect(args.amount_cents).toBe(5000);
    expect(calls[0].principal.kind).toBe("agent");
    expect(calls[0].principal.id).toBe("spec-1");
  });

  it("returns the handler's result verbatim with 200", async () => {
    const payload = { url: "https://checkout.stripe.com/c/cs_test_abc", session_id: "cs_test_abc" };
    const { app } = makeApp(
      () => payload,
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-2" }),
    );
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
  });

  it("dispatches even when the body is empty or malformed — validation lives on the handler", async () => {
    const { app, calls } = makeApp(
      () => ({ error: "invalid amount" }),
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-3" }),
    );
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ error: "invalid amount" });
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe("create_checkout_session");
  });

  it("dispatches a negative amount_cents — surface does not validate range", async () => {
    const { app, calls } = makeApp(
      () => ({ error: "invalid amount" }),
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-4" }),
    );
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: -50 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ error: "invalid amount" });
    expect(calls).toHaveLength(1);
    const args = calls[0].args as Record<string, unknown>;
    expect(args.amount_cents).toBe(-50);
  });
});
