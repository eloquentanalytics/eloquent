/**
 * Tests for the ServiceModule contract (spec/website.md §ServiceModule contract,
 * spec/SPEC.md §deployable_contract). The monorepo's root composition root
 * loads each service via `import("./lib/<svc>/dist/service.js").default` and
 * calls `service.createApp(process.env)`. This test exercises that contract.
 */

import { describe, expect, it } from "vitest";
import service from "../src/service.js";

describe("ServiceModule contract", () => {
  it("default export has name 'surfaces'", () => {
    expect(service.name).toBe("surfaces");
  });

  it("createApp returns a Hono app when env has minimal required vars", async () => {
    const app = await service.createApp({
      PORT: "0",
      BASE_URL: "http://test.local",
    } as NodeJS.ProcessEnv);
    expect(app).toBeDefined();
    expect(typeof app.fetch).toBe("function");
    expect(typeof app.request).toBe("function");
  });

  it("the produced app serves the agent homepage at GET /", async () => {
    const app = await service.createApp({
      PORT: "0",
      BASE_URL: "http://test.local",
    } as NodeJS.ProcessEnv);
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("the produced app serves the human shell at GET /app/", async () => {
    const app = await service.createApp({
      PORT: "0",
      BASE_URL: "http://test.local",
    } as NodeJS.ProcessEnv);
    const res = await app.request("/app/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("the produced app serves the catalog at GET /api/surfaces", async () => {
    const app = await service.createApp({
      PORT: "0",
      BASE_URL: "http://test.local",
    } as NodeJS.ProcessEnv);
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ pattern_id: string }>;
    expect(list.length).toBeGreaterThan(0);
  });

  it("the produced app dispatches list_surfaces at POST /api/tools/list_surfaces", async () => {
    const app = await service.createApp({
      PORT: "0",
      BASE_URL: "http://test.local",
    } as NodeJS.ProcessEnv);
    const res = await app.request("/api/tools/list_surfaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Array<{ pattern_id: string }>;
    expect(Array.isArray(data)).toBe(true);
  });
});
