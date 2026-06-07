/**
 * @surface billing_balance_surface
 * @category standard
 * @artifacts GET /api/balance
 * @standard_refs RFC 7235
 *
 * Tests for the billing_balance_surface.
 *
 * The surface is now a thin dispatcher: when the principal is authenticated,
 * it forwards to the host's `get_balance` tool and returns the handler's
 * result verbatim. When the principal is anonymous, the surface short-circuits
 * with 401 BEFORE dispatching — that auth check remains a surface-level
 * concern (the account-side adapter merges `specialistId` from the principal,
 * so we cannot let an anonymous call reach the handler).
 *
 * Because every test in this file explicitly registers billingBalanceSurface,
 * every backend used here must expose a `get_balance` handler — the registry's
 * fail-fast check in mountAll requires it.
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
import { billingBalanceSurface } from "../../src/surfaces/billing_balance_surface.js";
import type { Backend, Principal, RequestContext, ToolCall } from "../../src/types.js";

type StubFn = (call: ToolCall, ctx: RequestContext) => unknown | Promise<unknown>;

function makeApp(
  stub: StubFn = () => ({ balanceCents: 12345, usageCents: 678, heldCents: 90 }),
  resolvePrincipal?: () => Promise<Principal>,
) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(billingBalanceSurface);

  const calls: ToolCall[] = [];
  const backend: Backend = {
    handlers: {
      get_balance: async (call, ctx) => {
        calls.push(call);
        return stub(call, ctx);
      },
    },
    descriptors: {
      get_balance: {
        name: "get_balance",
        description: "Test stub for get_balance.",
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

describe("billing_balance_surface", () => {
  it("is registered with correct metadata", async () => {
    const { app } = makeApp();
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

  it("GET /api/balance returns 401 without authentication and does NOT dispatch", async () => {
    const { app, calls } = makeApp(() => ({ balanceCents: 1, usageCents: 0, heldCents: 0 }));
    const res = await app.request("/api/balance");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
    expect(calls).toHaveLength(0);
  });

  it("dispatches get_balance when authenticated", async () => {
    const payload = { balanceCents: 12345, usageCents: 678, heldCents: 90 };
    const { app, calls } = makeApp(
      () => payload,
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-1" }),
    );
    const res = await app.request("/api/balance");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe("get_balance");
    expect(calls[0].principal.kind).toBe("agent");
    expect(calls[0].principal.id).toBe("spec-1");
  });

  it("dispatches with empty args — adapter merges specialistId from principal", async () => {
    const { app, calls } = makeApp(
      () => ({ balanceCents: 0, usageCents: 0, heldCents: 0 }),
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-2" }),
    );
    const res = await app.request("/api/balance");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(typeof calls[0].args).toBe("object");
    expect(calls[0].args).not.toBeNull();
    expect(Object.keys(calls[0].args as Record<string, unknown>)).toEqual([]);
  });

  it("returns the handler's result verbatim", async () => {
    const payload = { balanceCents: 42, usageCents: 7, heldCents: 0 };
    const { app } = makeApp(
      () => payload,
      async (): Promise<Principal> => ({ kind: "agent", id: "spec-3" }),
    );
    const res = await app.request("/api/balance");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
  });
});
