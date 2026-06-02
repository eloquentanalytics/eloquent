import { describe, it, expect, vi, beforeEach } from "vitest";
import { app } from "../../../src/app.js";

describe("Surface activation event stream", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns X-Request-Id header on surface routes", async () => {
    const res = await app.request("/.well-known/ai-plugin.json");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    expect(res.headers.get("X-Request-Id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("returns X-Request-Id header on non-surface routes", async () => {
    const res = await app.request("/api/health");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("emits activation event for surface route (/.well-known/ai-plugin.json)", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});

    await app.request("/.well-known/ai-plugin.json");

    const activationLogs = spy.mock.calls
      .filter((call) => {
        try {
          const parsed = JSON.parse(call[0] as string);
          return parsed.event === "surface_activation";
        } catch {
          return false;
        }
      })
      .map((call) => JSON.parse(call[0] as string));

    expect(activationLogs.length).toBeGreaterThanOrEqual(1);

    const event = activationLogs.find(
      (e: Record<string, unknown>) => e.surface_id === "discovery_metadata_cards",
    );
    expect(event).toBeDefined();
    expect(event.method).toBe("GET");
    expect(event.path).toBe("/.well-known/ai-plugin.json");
    expect(event.status).toBe(200);
    expect(event.latency_ms).toBeTypeOf("number");
    expect(event.visitor_fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it("emits activation event for /.well-known/agent.json", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});

    await app.request("/.well-known/agent.json");

    const activationLogs = spy.mock.calls
      .filter((call) => {
        try {
          const parsed = JSON.parse(call[0] as string);
          return parsed.event === "surface_activation";
        } catch {
          return false;
        }
      })
      .map((call) => JSON.parse(call[0] as string));

    const event = activationLogs.find(
      (e: Record<string, unknown>) => e.surface_id === "a2a_delegation_surface",
    );
    expect(event).toBeDefined();
    expect(event.status).toBe(200);
  });

  it("does NOT emit activation event for non-surface routes", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});

    await app.request("/api/health");

    const activationLogs = spy.mock.calls.filter((call) => {
      try {
        const parsed = JSON.parse(call[0] as string);
        return parsed.event === "surface_activation";
      } catch {
        return false;
      }
    });

    expect(activationLogs.length).toBe(0);
  });
});
