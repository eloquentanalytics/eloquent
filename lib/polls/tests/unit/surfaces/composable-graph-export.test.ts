import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("composable_graph_export", () => {
  describe("GET /api/graph/node-spec", () => {
    it("returns 200 with node specification", async () => {
      const res = await app.request("/api/graph/node-spec");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("json_schema");
      expect(body).toHaveProperty("openapi_ref");
      expect(body).toHaveProperty("langchain_tool");
    });

    it("json_schema has correct input/output structure", async () => {
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      expect(body.json_schema.name).toBe("eloquent_poll");
      expect(body.json_schema.input.required).toContain("question");
      expect(body.json_schema.input.required).toContain("options");
      expect(body.json_schema.output.properties).toHaveProperty("poll_id");
      expect(body.json_schema.output.properties).toHaveProperty("winning_option");
      expect(body.json_schema.output.properties).toHaveProperty("tally");
    });

    it("langchain_tool has name and parameters", async () => {
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      expect(body.langchain_tool.name).toBe("eloquent_poll");
      expect(body.langchain_tool.parameters.required).toContain("question");
      expect(body.langchain_tool.parameters.required).toContain("options");
    });

    it("openapi_ref points to correct path", async () => {
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      expect(body.openapi_ref).toContain("/api/openapi.json");
      expect(body.openapi_ref).toContain("poll");
    });
  });
});
