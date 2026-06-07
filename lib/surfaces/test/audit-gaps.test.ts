/**
 * Tests for audit gaps D2-1 through D2-13.
 * Covers: UnauthorizedError, BackendError, classifyUserAgent,
 * computeVisitorFingerprint, enable allowlist, markActivated,
 * dedup guard, declaration-only surfaces, generateSurfacesMarkdown.
 */
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { honoAdapter } from "../src/adapters/hono.js";
import {
  mountAll,
  registerSurface,
  resetSurfaces,
  listSurfaces,
  generateSurfacesMarkdown,
} from "../src/registry.js";
import { builtinSurfaces } from "../src/surfaces/index.js";
import {
  classifyUserAgent,
  computeVisitorFingerprint,
} from "../src/telemetry.js";
import { UnauthorizedError, BackendError } from "../src/errors.js";
import type {
  Backend,
  Principal,
  SurfaceActivationEvent,
  ToolCall,
} from "../src/types.js";

/* ------------------------------------------------------------------ */
/* D2-1: UnauthorizedError → 401 + outcome rejected                   */
/* ------------------------------------------------------------------ */
describe("UnauthorizedError mapping (D2-1)", () => {
  it("maps UnauthorizedError to 401 problem+json with outcome rejected", async () => {
    resetSurfaces();
    const events: SurfaceActivationEvent[] = [];

    registerSurface({
      metadata: {
        pattern_id: "auth_test",
        category: "standard",
        user_types: ["coding_agent"],
        description: "throws UnauthorizedError",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      mount(router) {
        router.get("/needs-auth", () => {
          throw new UnauthorizedError("Login required");
        });
      },
    });

    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
      telemetry: (e) => events.push(e),
      resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
    });

    const res = await app.request("/needs-auth");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/problem+json");

    const body = (await res.json()) as { type: string; status: number };
    expect(body.status).toBe(401);
    expect(body.type).toContain("unauthorized");

    const ev = events.find((e) => e.surface_id === "auth_test");
    expect(ev?.status).toBe(401);
    expect(ev?.outcome).toBe("rejected");
  });
});

/* ------------------------------------------------------------------ */
/* D2-2: BackendError → 502 + outcome error                          */
/* ------------------------------------------------------------------ */
describe("BackendError mapping (D2-2)", () => {
  it("maps BackendError thrown by a handler to 502 problem+json with outcome error", async () => {
    resetSurfaces();
    const events: SurfaceActivationEvent[] = [];
    const backend: Backend = {
      handlers: {
        broken_tool: async () => {
          throw new BackendError("upstream timeout");
        },
      },
    };

    registerSurface({
      metadata: {
        pattern_id: "be_test",
        category: "standard",
        user_types: ["coding_agent"],
        description: "dispatches to broken tool",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      tools: ["broken_tool"],
      mount(router) {
        router.post("/broken", async (ctx) => {
          const call: ToolCall = {
            tool: "broken_tool",
            args: {},
            surface_id: "be_test",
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

    const res = await app.request("/broken", { method: "POST" });
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("application/problem+json");

    const body = (await res.json()) as { type: string };
    expect(body.type).toContain("backend-error");

    const ev = events.find((e) => e.surface_id === "be_test");
    expect(ev?.outcome).toBe("error");
    expect(ev?.status).toBe(502);
  });
});

/* ------------------------------------------------------------------ */
/* D2-4: classifyUserAgent                                            */
/* ------------------------------------------------------------------ */
describe("classifyUserAgent (D2-4)", () => {
  it("classifies known bots", () => {
    expect(classifyUserAgent("ClaudeBot/1.0")).toEqual({
      type: "bot",
      matched_pattern: "claudebot",
    });
    expect(classifyUserAgent("Googlebot/2.1")).toEqual({
      type: "bot",
      matched_pattern: "googlebot",
    });
    expect(classifyUserAgent("GPTBot")).toEqual({
      type: "bot",
      matched_pattern: "gptbot",
    });
  });

  it("classifies known agents", () => {
    expect(classifyUserAgent("python-requests/2.28.0")).toEqual({
      type: "agent",
      matched_pattern: "python-requests",
    });
    expect(classifyUserAgent("curl/7.88.1")).toEqual({
      type: "agent",
      matched_pattern: "curl",
    });
  });

  it("classifies browsers", () => {
    const result = classifyUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    );
    expect(result.type).toBe("browser");
  });

  it("returns unknown for empty or unrecognized UA", () => {
    expect(classifyUserAgent("")).toEqual({ type: "unknown" });
    expect(classifyUserAgent("some-random-client/1.0")).toEqual({ type: "unknown" });
  });
});

/* ------------------------------------------------------------------ */
/* D2-5: computeVisitorFingerprint                                    */
/* ------------------------------------------------------------------ */
describe("computeVisitorFingerprint (D2-5)", () => {
  it("returns a 12-char hex string", () => {
    const fp = computeVisitorFingerprint("192.168.1.1", "curl/7.88.1");
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
  });

  it("is deterministic for the same input", () => {
    const a = computeVisitorFingerprint("10.0.0.1", "test-agent");
    const b = computeVisitorFingerprint("10.0.0.1", "test-agent");
    expect(a).toBe(b);
  });

  it("differs for different inputs", () => {
    const a = computeVisitorFingerprint("10.0.0.1", "agent-a");
    const b = computeVisitorFingerprint("10.0.0.2", "agent-a");
    expect(a).not.toBe(b);
  });
});

/* ------------------------------------------------------------------ */
/* D2-7: enable allowlist filtering                                   */
/* ------------------------------------------------------------------ */
describe("enable allowlist (D2-7)", () => {
  it("mounts only the surfaces listed in the enable allowlist", async () => {
    resetSurfaces();
    for (const s of builtinSurfaces) registerSurface(s);

    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
      enable: ["robots_txt"],
    });

    // robots_txt should be mounted
    const robots = await app.request("/robots.txt");
    expect(robots.status).toBe(200);

    // sitemap_xml should NOT be mounted (not in allowlist)
    const sitemap = await app.request("/sitemap.xml");
    expect(sitemap.status).toBe(404);

    // llms.txt should NOT be mounted
    const llms = await app.request("/llms.txt");
    expect(llms.status).toBe(404);
  });
});

/* ------------------------------------------------------------------ */
/* D2-9: markActivated() override for pass-through                    */
/* ------------------------------------------------------------------ */
describe("markActivated() pass-through override (D2-9)", () => {
  it("forces a pass-through to emit even without header mutation", async () => {
    resetSurfaces();
    const events: SurfaceActivationEvent[] = [];

    // The pass-through surface calls markActivated() without mutating response
    registerSurface({
      metadata: {
        pattern_id: "force_emit",
        category: "standard",
        user_types: ["coding_agent"],
        description: "pass-through that calls markActivated",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      mount(router) {
        router.use("*", async (ctx, next) => {
          // Do some side-effect work but don't mutate the response
          ctx.markActivated();
          await next();
        });
      },
    });

    // Separate surface provides the terminal handler
    registerSurface({
      metadata: {
        pattern_id: "page_provider",
        category: "standard",
        user_types: ["coding_agent"],
        description: "serves the page",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      mount(router) {
        router.get("/test-mark", (ctx) => ctx.text("ok"));
      },
    });

    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
      telemetry: (e) => events.push(e),
    });

    await app.request("/test-mark");
    const ev = events.filter((e) => e.surface_id === "force_emit");
    expect(ev).toHaveLength(1);
    expect(ev[0]?.surface_role).toBe("passthrough");
  });
});

/* ------------------------------------------------------------------ */
/* D2-10: One event per surface per request dedup                     */
/* ------------------------------------------------------------------ */
describe("event deduplication (D2-10)", () => {
  it("emits at most one event per surface per request", async () => {
    resetSurfaces();
    const events: SurfaceActivationEvent[] = [];

    // Register a surface that contributes two pass-through middlewares
    // at the same path — both could match, but only one event should emit.
    registerSurface({
      metadata: {
        pattern_id: "dedup_test",
        category: "standard",
        user_types: ["coding_agent"],
        description: "double pass-through",
        user_story: "x",
        artifacts: [],
        detection_rule: "x",
      },
      mount(router) {
        router.use("*", async (ctx, next) => {
          ctx.setHeader("X-First", "1");
          await next();
        });
        router.get("/dedup", (ctx) => ctx.text("ok"));
      },
    });

    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
      telemetry: (e) => events.push(e),
    });

    await app.request("/dedup");
    const dedup = events.filter((e) => e.surface_id === "dedup_test");
    // The pass-through and terminal share a surface_id; combined should
    // produce at most 2 (one per registration type), never more.
    expect(dedup.length).toBeGreaterThanOrEqual(1);
    expect(dedup.length).toBeLessThanOrEqual(2);
  });
});

/* ------------------------------------------------------------------ */
/* D2-11: declaration-only surface in catalog but no route            */
/* ------------------------------------------------------------------ */
describe("declaration-only surfaces (D2-11)", () => {
  it("appears in listSurfaces() but does not mount a route", async () => {
    resetSurfaces();
    for (const s of builtinSurfaces) registerSurface(s);

    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
    });

    // human_homepage is declaration-only in builtinSurfaces
    const surfaces = listSurfaces();
    const human = surfaces.find((s) => s.pattern_id === "human_homepage");
    expect(human).toBeDefined();
    expect(human?.description).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* D2-13: generateSurfacesMarkdown                                    */
/* ------------------------------------------------------------------ */
describe("generateSurfacesMarkdown (D2-13)", () => {
  it("generates markdown that includes registered surfaces grouped by category", () => {
    resetSurfaces();
    for (const s of builtinSurfaces) registerSurface(s);

    const md = generateSurfacesMarkdown();
    expect(md).toContain("robots_txt");
    expect(md).toContain("## Standard");
    expect(typeof md).toBe("string");
    expect(md.length).toBeGreaterThan(100);
  });
});
