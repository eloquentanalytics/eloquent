/**
 * enforceScopes unit tests (SPEC §5.4, bug D4).
 *
 * Exercises the REAL enforceScopes function directly — it is a pure function
 * so no HTTP layer or database is needed.
 *
 * Bug D4: omitted level was defaulting to "info" and then 403-ing when the
 * scope minimum was above "info" (e.g. "warn"-scoped principal doing a bare
 * GET /api/tail). The fix (Option A): clamp an omitted/default level UP to
 * the scope minimum, symmetric with the service-injection branch. Only an
 * explicitly-requested out-of-scope (below-minimum) level 403s.
 */

import { describe, it, expect } from "vitest";
import { enforceScopes } from "../src/lib/filters.js";
import type { TailFilters } from "../src/lib/filters.js";

// ---------------------------------------------------------------------------
// Level clamping (the bug being fixed)
// ---------------------------------------------------------------------------

describe("enforceScopes — level clamping (D4)", () => {
  it("warn-scoped principal with no level param: allowed=true, level clamped to 'warn'", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, { services: "*", level: "warn" });
    expect(result.allowed).toBe(true);
    expect(filters.level).toBe("warn");
  });

  it("warn-scoped principal with explicit level:'info' (below scope): allowed=false with below-scope reason", () => {
    const filters: TailFilters = { level: "info" };
    const result = enforceScopes(filters, { services: "*", level: "warn" });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toMatch(/below scope minimum/i);
    }
  });

  it("warn-scoped principal with explicit level:'warn' (at scope): allowed=true", () => {
    const filters: TailFilters = { level: "warn" };
    const result = enforceScopes(filters, { services: "*", level: "warn" });
    expect(result.allowed).toBe(true);
  });

  it("warn-scoped principal with explicit level:'error' (above scope): allowed=true", () => {
    const filters: TailFilters = { level: "error" };
    const result = enforceScopes(filters, { services: "*", level: "warn" });
    expect(result.allowed).toBe(true);
  });

  it("debug-min scope with no level param: filters.level stays 'info' (not lowered to 'debug')", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, { services: "*", level: "debug" });
    expect(result.allowed).toBe(true);
    // Must NOT be lowered to 'debug'; 'info' is the default floor
    expect(filters.level).toBe("info");
  });

  it("unrestricted (info-min) scope with no level param: filters.level stays 'info'", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, { services: "*", level: "info" });
    expect(result.allowed).toBe(true);
    expect(filters.level).toBe("info");
  });

  it("error-scoped principal with no level param: allowed=true, level clamped to 'error'", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, { services: "*", level: "error" });
    expect(result.allowed).toBe(true);
    expect(filters.level).toBe("error");
  });

  it("error-scoped principal with explicit level:'debug' (well below scope): allowed=false", () => {
    const filters: TailFilters = { level: "debug" };
    const result = enforceScopes(filters, { services: "*", level: "error" });
    expect(result.allowed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Service injection (existing behavior — must stay intact)
// ---------------------------------------------------------------------------

describe("enforceScopes — service injection (existing behavior)", () => {
  it("restricted-service scope with no service param: injects the scope's services", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, {
      services: ["complete", "polls"],
      level: "info",
    });
    expect(result.allowed).toBe(true);
    expect(filters.service).toBe("complete,polls");
  });

  it("restricted-service scope with explicit in-scope service: allowed=true", () => {
    const filters: TailFilters = { service: "complete" };
    const result = enforceScopes(filters, {
      services: ["complete", "polls"],
      level: "info",
    });
    expect(result.allowed).toBe(true);
  });

  it("restricted-service scope with explicit out-of-scope service: allowed=false", () => {
    const filters: TailFilters = { service: "account" };
    const result = enforceScopes(filters, {
      services: ["complete", "polls"],
      level: "info",
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toMatch(/not in scope/i);
    }
  });

  it("wildcard scope with no service param: service filter untouched", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, { services: "*", level: "info" });
    expect(result.allowed).toBe(true);
    // No injection when scope is wildcard
    expect(filters.service).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Combined: service + level
// ---------------------------------------------------------------------------

describe("enforceScopes — combined service and level constraints", () => {
  it("warn-scoped, service-restricted principal with no params: injects service, clamps level", () => {
    const filters: TailFilters = {};
    const result = enforceScopes(filters, {
      services: "complete",
      level: "warn",
    });
    expect(result.allowed).toBe(true);
    expect(filters.service).toBe("complete");
    expect(filters.level).toBe("warn");
  });

  it("warn-scoped, service-restricted principal with explicit out-of-scope service: 403", () => {
    const filters: TailFilters = { service: "account" };
    const result = enforceScopes(filters, {
      services: "complete",
      level: "warn",
    });
    expect(result.allowed).toBe(false);
  });
});
