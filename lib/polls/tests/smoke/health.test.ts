import { describe, it, expect } from "vitest";
import { app } from "../../src/app.js";

describe("Health endpoint", () => {
  it("returns 200 with status ok", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.timestamp).toBeDefined();
  });
});
