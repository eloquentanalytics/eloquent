import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("schema_first_routing_descriptions", () => {
  describe("GET /api/routing-descriptions.json", () => {
    it("returns 200 with routing descriptions", async () => {
      const res = await app.request("/api/routing-descriptions.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("eloquent-poll");
      expect(body.version).toBe("1.0.0");
    });

    it("includes routes array with x-agent-hints", async () => {
      const res = await app.request("/api/routing-descriptions.json");
      const body = await res.json();
      expect(Array.isArray(body.routes)).toBe(true);
      expect(body.routes.length).toBeGreaterThanOrEqual(4);

      for (const route of body.routes) {
        expect(route).toHaveProperty("path");
        expect(route).toHaveProperty("method");
        expect(route).toHaveProperty("operation_id");
        expect(route).toHaveProperty("x-agent-hints");
        expect(route["x-agent-hints"]).toHaveProperty("when_to_use");
        expect(route["x-agent-hints"]).toHaveProperty("requires_auth");
      }
    });

    it("contains the /api/poll route", async () => {
      const res = await app.request("/api/routing-descriptions.json");
      const body = await res.json();
      const pollRoute = body.routes.find((r: { path: string }) => r.path === "/api/poll");
      expect(pollRoute).toBeDefined();
      expect(pollRoute.method).toBe("POST");
      expect(pollRoute.operation_id).toBe("createPoll");
    });
  });
});
