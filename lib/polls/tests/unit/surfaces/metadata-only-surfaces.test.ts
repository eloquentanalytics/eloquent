import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

const VALID_USER_TYPES = new Set(["human", "coding_agent", "browser_agent"]);

const METADATA_ONLY_SURFACES = [
  { pattern_id: "canonical_api_surface", category: "standard" },
  { pattern_id: "mcp_tool_surface", category: "standard" },
  { pattern_id: "react_web_ui", category: "standard" },
  { pattern_id: "cli_wrapper", category: "standard" },
  { pattern_id: "installable_client_libraries", category: "standard" },
  { pattern_id: "package_registry_presence", category: "standard" },
  { pattern_id: "llms_txt_and_markdown_docs_surface", category: "emerging" },
  { pattern_id: "free_trial_credits_surface", category: "standard" },
  { pattern_id: "prepaid_api_key_surface", category: "speculative" },
];

describe("Metadata-only surfaces", () => {
  it("all 9 metadata-only surfaces are registered", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.map((s: { pattern_id: string }) => s.pattern_id);

    for (const surface of METADATA_ONLY_SURFACES) {
      expect(ids).toContain(surface.pattern_id);
    }
  });

  it("each metadata-only surface has correct category", async () => {
    const res = await app.request("/api/surfaces");
    const body = await res.json();
    const byId = new Map(body.map((s: { pattern_id: string }) => [s.pattern_id, s]));

    for (const expected of METADATA_ONLY_SURFACES) {
      const surface = byId.get(expected.pattern_id) as { category: string };
      expect(surface).toBeDefined();
      expect(surface.category).toBe(expected.category);
    }
  });

  it("each metadata-only surface has non-empty description and artifacts", async () => {
    const res = await app.request("/api/surfaces");
    const body = await res.json();
    const byId = new Map(body.map((s: { pattern_id: string }) => [s.pattern_id, s]));

    for (const expected of METADATA_ONLY_SURFACES) {
      const surface = byId.get(expected.pattern_id) as {
        description: string;
        artifacts: string[];
        user_story: string;
        user_types: string[];
      };
      expect(surface.description.length).toBeGreaterThan(0);
      expect(surface.artifacts.length).toBeGreaterThan(0);
      expect(surface.user_story.length).toBeGreaterThan(0);
      expect(Array.isArray(surface.user_types)).toBe(true);
      expect(surface.user_types.length).toBeGreaterThan(0);
      for (const ut of surface.user_types) {
        expect(VALID_USER_TYPES.has(ut)).toBe(true);
      }
    }
  });
});
