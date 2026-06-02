import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("markdown_negotiation_surface", () => {
  describe("Accept: text/markdown content negotiation", () => {
    it("returns markdown for homepage with Accept: text/markdown", async () => {
      const res = await app.request("/", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/markdown");
      const body = await res.text();
      expect(body).toContain("# Eloquent Poll");
    });

    it("returns markdown for /pricing with Accept: text/markdown", async () => {
      const res = await app.request("/pricing", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/markdown");
      const body = await res.text();
      expect(body).toContain("# Pricing");
      expect(body).toContain("Usage-Based");
    });

    it("returns markdown for /surfaces with Accept: text/markdown", async () => {
      const res = await app.request("/surfaces", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/markdown");
      const body = await res.text();
      expect(body).toContain("# Interaction Surfaces");
    });

    it("does not affect API endpoints", async () => {
      const res = await app.request("/api/health", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      // API endpoints should still return JSON
      expect(res.headers.get("Content-Type")).toContain("application/json");
    });

    it("does not affect .well-known endpoints", async () => {
      const res = await app.request("/.well-known/api-catalog", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.status).toBe(200);
      // .well-known should still return their native format
      expect(res.headers.get("Content-Type")).toContain("application/linkset+json");
    });

    it("returns normal HTML without Accept: text/markdown", async () => {
      const res = await app.request("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
    });

    it("includes cache headers for markdown responses", async () => {
      const res = await app.request("/", {
        headers: { Accept: "text/markdown" },
      });
      expect(res.headers.get("Cache-Control")).toBeDefined();
    });
  });
});
