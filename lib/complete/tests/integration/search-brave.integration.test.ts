import { describe, it, expect } from "vitest";
import { BraveBackend } from "../../src/search/brave.js";

const hasKey = !!process.env.BRAVE_API_KEY;

describe.skipIf(!hasKey)("Brave search — live integration", () => {
  it("returns well-formed results within 5s", async () => {
    const backend = new BraveBackend({ apiKey: process.env.BRAVE_API_KEY! });
    const start = Date.now();
    const results = await backend.search("latest news");
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(5500);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(typeof r.url).toBe("string");
      expect(typeof r.title).toBe("string");
      expect(typeof r.snippet).toBe("string");
    }
  });
});
