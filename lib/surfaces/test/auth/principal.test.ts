/**
 * Tests for §7 principalFromAuth contract — three principal mappings.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 */

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  principalFromAuth,
  type AuthResult,
  type Principal,
} from "../../src/auth/index.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Build a minimal Hono context with a pre-set eqAuth value. */
function makeContextWithAuth(auth: AuthResult | null): Parameters<typeof principalFromAuth>[0] {
  // We use a real Hono context via a tiny in-process request
  // The simplest approach is to mock the context's get() method.
  return {
    get: (key: string) => {
      if (key === "eqAuth") return auth as unknown;
      return undefined;
    },
  } as unknown as Parameters<typeof principalFromAuth>[0];
}

function makeAuth(overrides: Partial<AuthResult>): AuthResult {
  return {
    specialistId: null,
    email: null,
    isMaster: false,
    isOwner: false,
    method: "bearer",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// §7 — three principal mappings
// ---------------------------------------------------------------------------

describe("principalFromAuth — §7 three principal mappings", () => {
  it("returns { kind: 'agent', id: specialistId } when specialistId is non-null", () => {
    const ctx = makeContextWithAuth(makeAuth({ specialistId: "spec-123" }));
    const principal = principalFromAuth(ctx);
    expect(principal).toEqual({ kind: "agent", id: "spec-123" });
  });

  it("returns { kind: 'agent', id: 'master' } for master auth", () => {
    const ctx = makeContextWithAuth(makeAuth({ isMaster: true, specialistId: null }));
    const principal = principalFromAuth(ctx);
    expect(principal).toEqual({ kind: "agent", id: "master" });
  });

  it("returns { kind: 'anonymous' } when no auth (null eqAuth)", () => {
    const ctx = makeContextWithAuth(null);
    const principal = principalFromAuth(ctx);
    expect(principal).toEqual({ kind: "anonymous" });
  });

  it("returns { kind: 'anonymous' } when specialistId is null and not master (service key case)", () => {
    const ctx = makeContextWithAuth(makeAuth({ specialistId: null, isMaster: false }));
    const principal = principalFromAuth(ctx);
    // Service keys (specialist_id null, not master) → anonymous principal
    expect(principal.kind).toBe("anonymous");
  });
});

// ---------------------------------------------------------------------------
// §7 — integration: principalFromAuth reads from Hono context eqAuth
// ---------------------------------------------------------------------------
describe("principalFromAuth — reads from Hono context", () => {
  it("works with a real Hono context object", async () => {
    const app = new Hono();
    let captured: Principal | undefined;

    app.get("/test", (c) => {
      c.set("eqAuth", makeAuth({ specialistId: "spec-from-context" }));
      captured = principalFromAuth(c);
      return c.json({ ok: true });
    });

    await app.request("/test");
    expect(captured).toEqual({ kind: "agent", id: "spec-from-context" });
  });

  it("master key path yields id='master' from real context", async () => {
    const app = new Hono();
    let captured: Principal | undefined;

    app.get("/test", (c) => {
      c.set("eqAuth", makeAuth({ isMaster: true, specialistId: null }));
      captured = principalFromAuth(c);
      return c.json({ ok: true });
    });

    await app.request("/test");
    expect(captured).toEqual({ kind: "agent", id: "master" });
  });
});
