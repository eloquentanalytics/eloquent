import { describe, expect, it } from "vitest";
import { buildActivationEvent } from "../src/telemetry.js";
import type { Principal, RequestContext, SurfaceMetadata } from "../src/types.js";

/**
 * Unit tests for the `access_pattern` field on `SurfaceActivationEvent`, stamped
 * by `buildActivationEvent`. The field is the value 1:1 with
 * `surfaces.access_pattern.tag` (SPEC.md catalog_schema → access_pattern;
 * spec/probe.md §6). It is sourced exactly the way `tool` is — from a
 * request-scoped marker (`ctx.set("access_pattern", …)`), falling back to a
 * request signal the affordance carries: a `?via=…` query param or an
 * `X-Eloquent-Access-Pattern` header. Unset on every other request.
 */

const META: SurfaceMetadata = {
  pattern_id: "test_surface",
  category: "standard",
  user_types: ["coding_agent"],
  description: "x",
  user_story: "x",
  artifacts: [],
  detection_rule: "x",
};

/** Minimal fake RequestContext sufficient for buildActivationEvent. */
function fakeCtx(opts: {
  scope?: Record<string, unknown>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  status?: number;
}): RequestContext {
  const scope: Record<string, unknown> = { requestId: "req-1", ...(opts.scope ?? {}) };
  const query = opts.query ?? {};
  const headers = opts.headers ?? {};
  const principal: Principal = { kind: "anonymous" };
  const res = new Response("", { status: opts.status ?? 200 });

  return {
    method: "GET",
    path: "/test",
    url: "http://t/test",
    clientIp: "127.0.0.1",
    principal,
    header: (name) => headers[name.toLowerCase()],
    query: (name) => query[name],
    jsonBody: async () => ({}) as never,
    textBody: async () => "",
    get: <T = unknown>(key: string) => scope[key] as T | undefined,
    set: (key, value) => {
      scope[key] = value;
    },
    setHeader: () => {},
    json: (data) => new Response(JSON.stringify(data)),
    text: (body) => new Response(body),
    html: (body) => new Response(body),
    res,
    setResponse: () => {},
    dispatch: async () => {
      throw new Error("not used");
    },
    fail: () => res,
    markActivated: () => {},
    hasActed: () => false,
  };
}

function build(ctx: RequestContext) {
  return buildActivationEvent({ meta: META, role: "terminal", ctx, startedAt: Date.now() });
}

describe("buildActivationEvent — access_pattern", () => {
  it("omits access_pattern when no marker, param, or header is present", () => {
    const ev = build(fakeCtx({}));
    expect(ev.access_pattern).toBeUndefined();
  });

  it("stamps access_pattern from a request-scoped marker (ctx.set)", () => {
    const ev = build(fakeCtx({ scope: { access_pattern: "annotated_form" } }));
    expect(ev.access_pattern).toBe("annotated_form");
  });

  it("stamps access_pattern from the ?via= query param when no marker is set", () => {
    const ev = build(fakeCtx({ query: { via: "probe" } }));
    expect(ev.access_pattern).toBe("probe");
  });

  it("stamps access_pattern from the X-Eloquent-Access-Pattern header", () => {
    const ev = build(fakeCtx({ headers: { "x-eloquent-access-pattern": "mcp_transport" } }));
    expect(ev.access_pattern).toBe("mcp_transport");
  });

  it("prefers the request-scoped marker over the request signals", () => {
    const ev = build(
      fakeCtx({
        scope: { access_pattern: "from_marker" },
        query: { via: "from_param" },
        headers: { "x-eloquent-access-pattern": "from_header" },
      }),
    );
    expect(ev.access_pattern).toBe("from_marker");
  });

  it("prefers the ?via= param over the header when no marker is set", () => {
    const ev = build(
      fakeCtx({
        query: { via: "from_param" },
        headers: { "x-eloquent-access-pattern": "from_header" },
      }),
    );
    expect(ev.access_pattern).toBe("from_param");
  });

  it("treats an empty marker/param/header as unset", () => {
    const ev = build(fakeCtx({ scope: { access_pattern: "" }, query: { via: "" } }));
    expect(ev.access_pattern).toBeUndefined();
  });
});
