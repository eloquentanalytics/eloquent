import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { honoAdapter } from "../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../src/registry.js";
import { ValidationError } from "../src/errors.js";
import type { Backend, Principal, SurfaceActivationEvent, ToolCall } from "../src/types.js";

function harness() {
  resetSurfaces();
  const events: SurfaceActivationEvent[] = [];
  const backend: Backend = { handlers: {} };

  registerSurface({
    metadata: {
      pattern_id: "boom",
      category: "standard",
      user_types: ["coding_agent"],
      description: "throws",
      user_story: "x",
      artifacts: [],
      detection_rule: "x",
    },
    mount(router) {
      router.get("/boom", () => {
        throw new ValidationError("bad input");
      });
      router.post("/unknown-tool", async (ctx) => {
        const call: ToolCall = {
          tool: "does_not_exist",
          args: {},
          surface_id: "boom",
          principal: ctx.principal,
          request_id: ctx.get<string>("requestId") ?? "",
        };
        const { response } = await ctx.dispatch(call);
        return response;
      });
    },
  });

  const app = new Hono();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "t", baseUrl: "http://t" },
    telemetry: (e) => events.push(e),
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return { app, events };
}

describe("error taxonomy + in-wrapper mapping", () => {
  it("maps ValidationError to 400 problem+json with outcome rejected", async () => {
    const { app, events } = harness();
    const res = await app.request("/boom");
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    const body = (await res.json()) as { type: string; status: number };
    expect(body.status).toBe(400);
    expect(body.type).toContain("validation-error");

    const ev = events.find((e) => e.surface_id === "boom");
    expect(ev?.status).toBe(400);
    expect(ev?.outcome).toBe("rejected");
  });

  it("maps an unknown tool to ToolNotFoundError -> 500 / outcome error", async () => {
    const { app, events } = harness();
    const res = await app.request("/unknown-tool", { method: "POST" });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { type: string };
    expect(body.type).toContain("tool-not-found");

    const ev = events.find((e) => e.path === "/unknown-tool");
    expect(ev?.outcome).toBe("error");
    expect(ev?.status).toBe(500);
  });

  it("fails fast at mount when a declared tool name is missing", () => {
    resetSurfaces();
    registerSurface({
      metadata: {
        pattern_id: "needs_tool",
        category: "standard",
        user_types: ["coding_agent"],
        description: "x",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      tools: ["ghost_tool"],
      mount() {},
    });
    const app = new Hono();
    expect(() =>
      mountAll(honoAdapter(app), {
        backend: { handlers: {} },
        config: { serviceName: "t", baseUrl: "http://t" },
      }),
    ).toThrow(/unknown tool/);
  });
});
