import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  registerSurface,
  listSurfaces,
  collectOpenApiPaths,
  generateSurfacesMarkdown,
  mountAllSurfaces,
} from "../../../src/surfaces/registry.js";
// The neutral registry is the delegated source of truth. The bridge re-points
// polls' registry plumbing here without touching the 43 surface modules.
import { listSurfaces as neutralListSurfaces } from "eloquentsurfaces";
import { log } from "../../../src/lib/logger.js";

// A unique probe surface used only by this test. Registering through polls'
// registerSurface must (a) make it visible via BOTH polls' listSurfaces and the
// neutral eloquentsurfaces.listSurfaces (proving storage delegates), and (b)
// keep its Hono mount mountable via polls' mountAllSurfaces with the existing
// activation telemetry shape.
const PROBE_ID = "registry_bridge_probe_surface";

function registerProbe(): void {
  registerSurface({
    metadata: {
      pattern_id: PROBE_ID,
      category: "standard",
      user_types: ["coding_agent"],
      description: "probe surface for the registry-bridge test",
      user_story: "As the bridge test, I register a probe to assert delegation.",
      artifacts: ["GET /__registry_bridge_probe"],
      detection_rule: "GET /__registry_bridge_probe",
    },
    openapi: {
      "/__registry_bridge_probe": {
        get: {
          operationId: "getRegistryBridgeProbe",
          summary: "Registry bridge probe",
          description: "Probe endpoint asserting the bridge mounts Hono surfaces.",
          tags: ["Discovery"],
          responses: {
            "200": {
              description: "probe ok",
              content: { "text/plain": { schema: { type: "string" } } },
            },
          },
        },
      },
    },
    mount(app: Hono) {
      app.get("/__registry_bridge_probe", (c) => {
        c.header("Content-Type", "text/plain; charset=utf-8");
        return c.text("probe-ok");
      });
    },
  });
}

describe("polls surface registry delegates to the neutral eloquentsurfaces registry", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    registerProbe();
  });

  it("stores registrations in the neutral registry (listSurfaces delegates)", () => {
    const neutralIds = neutralListSurfaces().map((s) => s.pattern_id);
    expect(neutralIds).toContain(PROBE_ID);

    // polls' own listSurfaces reads from the same neutral source of truth.
    const pollsIds = listSurfaces().map((s) => s.pattern_id);
    expect(pollsIds).toContain(PROBE_ID);

    // Same catalog, same membership — both views agree.
    expect(new Set(pollsIds)).toEqual(new Set(neutralIds));
  });

  it("collectOpenApiPaths surfaces the registered openapi fragment", () => {
    const paths = collectOpenApiPaths();
    expect(paths).toHaveProperty("/__registry_bridge_probe");
  });

  it("generateSurfacesMarkdown renders the bridged pattern_id under its category", () => {
    const md = generateSurfacesMarkdown();
    // Byte-parity wording: polls renders "Eloquent Poll exposes N ..." exactly.
    expect(md).toContain("Eloquent Poll exposes");
    expect(md).toContain("Discovery & Interaction Surfaces");
    expect(md).toContain("### Standard");
    expect(md).toContain(PROBE_ID);
  });

  it("mountAllSurfaces still mounts the Hono surface and serves it", async () => {
    const app = new Hono();
    mountAllSurfaces(app);
    const res = await app.request("/__registry_bridge_probe");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/plain/i);
    expect(await res.text()).toBe("probe-ok");
  });

  it("emits the UNCHANGED SurfaceActivationEvent shape through the mount path", async () => {
    const spy = vi.spyOn(log, "info").mockImplementation(() => log as never);

    const app = new Hono();
    mountAllSurfaces(app);
    await app.request("/__registry_bridge_probe");

    const activation = spy.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .find(
        (payload) =>
          payload &&
          payload.event === "surface_activation" &&
          payload.surface_id === PROBE_ID,
      );

    expect(activation).toBeDefined();
    const event = activation as Record<string, unknown>;

    // Exact polls event shape — the neutral tracer adds surface_role / outcome /
    // site_id, which polls' consumers must NOT see. The bridge keeps polls'
    // own surface-events middleware, so these stay absent.
    expect(event).not.toHaveProperty("surface_role");
    expect(event).not.toHaveProperty("outcome");
    expect(event).not.toHaveProperty("site_id");

    // The fields polls' consumers depend on remain present and correctly typed.
    expect(event.event).toBe("surface_activation");
    expect(event.surface_id).toBe(PROBE_ID);
    expect(event.surface_category).toBe("standard");
    expect(event.method).toBe("GET");
    expect(event.path).toBe("/__registry_bridge_probe");
    expect(event.status).toBe(200);
    expect(typeof event.latency_ms).toBe("number");
    expect(event.visitor_fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(typeof event.request_id).toBe("string");
  });
});
