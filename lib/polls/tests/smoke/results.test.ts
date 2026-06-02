import { describe, it, expect } from "vitest";
import { app } from "../../src/app.js";

describe("Results endpoints", () => {
  it("recent is publicly accessible", async () => {
    const res = await app.request("/api/results/recent");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
  });

  it("result detail returns 404 for nonexistent", async () => {
    const res = await app.request("/api/results/EP-2099-01-01-nonexistent");
    expect(res.status).toBe(404);
  });
});
