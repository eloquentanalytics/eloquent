/**
 * link_headers surface — humanAppPath rel=alternate advertisement (d9)
 *
 * The link_headers surface must append a `Link: <humanAppPath>; rel="alternate"`
 * header to every GET / HTML response so a human who lands on the agent page can
 * navigate to the human-facing app. It must NOT clobber existing Link entries.
 */

import { describe, expect, it } from "vitest";
import { createSurfacesApp } from "../../src/app.js";

describe("link_headers surface — humanAppPath rel=alternate", () => {
  it("includes Link: rel=alternate pointing to the default humanAppPath (/app) when none is configured", async () => {
    const app = createSurfacesApp(
      { serviceName: "Test", baseUrl: "http://test.local" },
      {},
    );
    const res = await app.request("/");
    const link = res.headers.get("Link") ?? "";
    expect(link).toContain('rel="alternate"');
    expect(link).toContain("http://test.local/app");
  });

  it("uses a custom humanAppPath when configured", async () => {
    const app = createSurfacesApp(
      { serviceName: "Test", baseUrl: "http://test.local", humanAppPath: "/human" },
      {},
    );
    const res = await app.request("/");
    const link = res.headers.get("Link") ?? "";
    expect(link).toContain('rel="alternate"');
    expect(link).toContain("http://test.local/human");
  });

  it("preserves existing Link header entries alongside rel=alternate", async () => {
    const app = createSurfacesApp(
      { serviceName: "Test", baseUrl: "http://test.local" },
      {},
    );
    const res = await app.request("/");
    const link = res.headers.get("Link") ?? "";
    // Pre-existing entries must still be present
    expect(link).toContain('rel="agent-card"');
    expect(link).toContain('rel="api-catalog"');
    expect(link).toContain('rel="mcp-server-card"');
    // New alternate entry must also be present
    expect(link).toContain('rel="alternate"');
  });

  it("does NOT include humanAppPath in the llms.txt body (agents-only surface)", async () => {
    const app = createSurfacesApp(
      { serviceName: "Test", baseUrl: "http://test.local", humanAppPath: "/app" },
      {},
    );
    const res = await app.request("/llms.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    // llms.txt is agents-only; it must not advertise the human path
    expect(body).not.toContain("/app");
  });
});
