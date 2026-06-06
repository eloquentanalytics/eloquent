import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { honoAdapter } from "../src/adapters/hono.js";
import { createReferenceApp } from "../src/reference/app.js";
import { collectTools, mountAll, registerSurface, resetSurfaces } from "../src/registry.js";
import type { SurfaceActivationEvent } from "../src/types.js";

function makeApp() {
  const events: SurfaceActivationEvent[] = [];
  const app = createReferenceApp(
    { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    { telemetry: (e) => events.push(e) },
  );
  return { app, events };
}

describe("terminal surfaces", () => {
  it("serves robots.txt and emits one terminal activation event", async () => {
    const { app, events } = makeApp();
    const res = await app.request("/robots.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Sitemap: http://test.local/sitemap.xml");

    const robots = events.filter((e) => e.surface_id === "robots_txt");
    expect(robots).toHaveLength(1);
    expect(robots[0]?.surface_role).toBe("terminal");
    expect(robots[0]?.outcome).toBe("ok");
    expect(robots[0]?.site_id).toBe("Test Service");
    expect(robots[0]?.tool).toBeUndefined();
  });

  it("preserves an explicitly-set Content-Type (no responder clobbering)", async () => {
    const { app } = makeApp();
    const sitemap = await app.request("/sitemap.xml");
    expect(sitemap.headers.get("content-type")).toContain("application/xml");
    expect(sitemap.headers.get("cache-control")).toContain("max-age");

    const catalog = await app.request("/.well-known/api-catalog");
    expect(catalog.headers.get("content-type")).toContain("application/linkset+json");
  });

  it("serves the catalog at /api/surfaces", async () => {
    const { app } = makeApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ pattern_id: string }>;
    expect(list.some((s) => s.pattern_id === "robots_txt")).toBe(true);
  });

  // Regression for the openapi-not-mounted bug:
  // surfaces declare per-route `openapi:` fragments and the agent_homepage +
  // human_homepage advertise GET /api/openapi as a discovery endpoint, but no
  // surface actually mounted that path — agents following the homepage link
  // got 404. mountAll now mounts the aggregated document next to /api/surfaces.
  it("serves an OpenAPI document aggregated from every registered surface at /api/openapi", async () => {
    const { app } = makeApp();
    const res = await app.request("/api/openapi");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const doc = (await res.json()) as {
      openapi: string;
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe("Test Service");

    // At minimum, fragments contributed by the builtin discovery surfaces
    // (robots, sitemap, llms.txt, oauth discovery, api catalog, MCP card,
    // A2A card) must be present in the aggregated paths map.
    expect(doc.paths["/robots.txt"]).toBeTruthy();
    expect(doc.paths["/llms.txt"]).toBeTruthy();
    expect(doc.paths["/.well-known/mcp/server-card.json"]).toBeTruthy();
  });

  it("includes mirror + llm tools in the MCP server card", async () => {
    const { app } = makeApp();
    const res = await app.request("/.well-known/mcp/server-card.json");
    const card = (await res.json()) as { tools: Array<{ name: string }> };
    const names = card.tools.map((t) => t.name);
    expect(names).toContain("mirror");
    expect(names).toContain("llm");
  });
});

describe("dispatch", () => {
  it("routes /api/echo to the mirror tool and tags the event", async () => {
    const { app, events } = makeApp();
    const res = await app.request("/api/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { echo: { tool: string; args: unknown } };
    expect(data.echo.tool).toBe("mirror");
    expect(data.echo.args).toEqual({ hello: "world" });

    const ev = events.find((e) => e.surface_id === "reference_tool_invocation");
    expect(ev?.tool).toBe("mirror");
    expect(ev?.outcome).toBe("ok");
  });

  it("routes /api/complete to the llm tool (offline fabrication)", async () => {
    const { app, events } = makeApp();
    const res = await app.request("/api/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "is the sky blue?" }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { tool: string; completion: string };
    expect(data.tool).toBe("llm");
    expect(typeof data.completion).toBe("string");

    const ev = events.find((e) => e.tool === "llm");
    expect(ev).toBeDefined();
  });
});

describe("pass-through tracing (emit-when-acted)", () => {
  it("emits link_headers on GET / (HTML) but not on robots.txt", async () => {
    const { app, events } = makeApp();
    await app.request("/");
    await app.request("/robots.txt");

    const linkEvents = events.filter((e) => e.surface_id === "link_headers");
    expect(linkEvents).toHaveLength(1);
    expect(linkEvents[0]?.surface_role).toBe("passthrough");
    expect(linkEvents[0]?.path).toBe("/");
  });

  it("stamps the Link header on the homepage", async () => {
    const { app } = makeApp();
    const res = await app.request("/");
    expect(res.headers.get("Link")).toContain('rel="agent-card"');
  });

  it("emits a pass-through that stamps a header BEFORE next(), and not a no-op next()", async () => {
    resetSurfaces();
    const events: SurfaceActivationEvent[] = [];
    registerSurface({
      metadata: { pattern_id: "stamp_before", category: "standard", user_types: ["coding_agent"], description: "x", user_story: "x", artifacts: [], detection_rule: "x" },
      mount(router) {
        router.use("*", async (ctx, next) => {
          ctx.setHeader("X-Stamp", "1");
          await next();
        });
        router.get("/page", (ctx) => ctx.text("hi"));
      },
    });
    registerSurface({
      metadata: { pattern_id: "noop_pass", category: "standard", user_types: ["coding_agent"], description: "x", user_story: "x", artifacts: [], detection_rule: "x" },
      mount(router) {
        router.use("*", async (_ctx, next) => {
          await next();
        });
      },
    });
    const app = new Hono();
    mountAll(honoAdapter(app), {
      backend: { handlers: {} },
      config: { serviceName: "t", baseUrl: "http://t" },
      telemetry: (e) => events.push(e),
    });

    const res = await app.request("/page");
    expect(res.headers.get("X-Stamp")).toBe("1");
    expect(events.filter((e) => e.surface_id === "stamp_before")).toHaveLength(1);
    expect(events.filter((e) => e.surface_id === "noop_pass")).toHaveLength(0);
  });
});

describe("collectTools", () => {
  it("returns backend descriptors as source of truth", () => {
    makeApp();
    const tools = collectTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(["llm", "mirror"]);
  });
});
