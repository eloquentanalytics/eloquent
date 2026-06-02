import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

const VALID_USER_TYPES = new Set(["human", "coding_agent", "browser_agent"]);

const EXPECTED_PATTERN_IDS = [
  "canonical_api_surface",
  "mcp_tool_surface",
  "cli_wrapper",
  "a2a_delegation_surface",
  "react_web_ui",
  "installable_client_libraries",
  "package_registry_presence",
  "schema_first_routing_descriptions",
  "discovery_metadata_cards",
  "model_variant_seo_surface",
  "llms_txt_and_markdown_docs_surface",
  "user_home_mirror_skills",
  "machine_readable_recovery_guidance",
  "streaming_status_partial_progress",
  "cost_aware_invocation",
  "sdk_generated_examples_and_quickstarts",
  "feedback_loop_endpoint",
  "intent_signature_matching",
  "speculative_execution_dry_run",
  "machine_readable_reputation_surface",
  "composable_graph_export",
  "behavioral_profile_risk_posture",
  "zero_context_invocation",
];

describe("GET /api/surfaces", () => {
  it("returns 200 with array of surfaces", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBeGreaterThanOrEqual(23);
  });

  it("contains all 23 expected pattern_ids", async () => {
    const res = await app.request("/api/surfaces");
    const body = await res.json();
    const ids = body.map((s: { pattern_id: string }) => s.pattern_id);
    for (const expected of EXPECTED_PATTERN_IDS) {
      expect(ids).toContain(expected);
    }
  });

  it("each surface has required metadata fields", async () => {
    const res = await app.request("/api/surfaces");
    const body = await res.json();
    for (const surface of body) {
      expect(surface).toHaveProperty("pattern_id");
      expect(surface).toHaveProperty("category");
      expect(surface).toHaveProperty("user_types");
      const userTypes = (surface as { user_types: string[] }).user_types;
      expect(Array.isArray(userTypes)).toBe(true);
      expect(userTypes.length).toBeGreaterThan(0);
      for (const ut of userTypes) {
        expect(VALID_USER_TYPES.has(ut)).toBe(true);
      }
      expect(surface).toHaveProperty("description");
      expect(surface).toHaveProperty("user_story");
      expect(typeof (surface as { user_story: string }).user_story).toBe("string");
      expect((surface as { user_story: string }).user_story.length).toBeGreaterThan(0);
      expect(surface).toHaveProperty("artifacts");
      expect(surface).toHaveProperty("detection_rule");
      expect(["standard", "emerging", "speculative"]).toContain(surface.category);
    }
  });
});
