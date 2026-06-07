import { describe, it, expect } from "vitest";
import { app } from "../../src/app.js";
import { MIRROR_HTTP_PATHS } from "../../src/surfaces/user_home_mirror_skills.js";

// /api/checkout, /api/deposit, /api/wallet/*, and /api/balance are served
// by the account service (account.eloquentanalytics.com) and intentionally
// absent from polls' OpenAPI doc; the matching surfaces no longer register
// here.
const EXPECTED_SURFACE_PATHS = [
  "/.well-known/agent.json",
  "/api/a2a/tasks/send",
  "/api/routing-descriptions.json",
  "/.well-known/ai-plugin.json",
  "/api/agent-card",
  ...MIRROR_HTTP_PATHS,
  "/api/errors/catalog",
  "/api/poll/stream",
  "/api/poll/estimate",
  "/api/poll/dry-run",
  "/api/poll",
  "/api/examples",
  "/api/examples/{language}",
  "/api/feedback",
  "/api/feedback/{pollId}",
  "/api/intents",
  "/api/intents/match",
  "/api/reputation",
  "/api/reputation/models",
  "/api/graph/node-spec",
  "/api/graph/mermaid/{pollId}",
  "/api/profiles",
  "/api/models",
];

// Billing / wallet pattern_ids (stripe_checkout_surface, x402_deposit_surface,
// siwe_wallet_auth_surface, billing_balance_surface, free_trial_credits_surface,
// prepaid_api_key_surface) live in lib/account; they're not part of polls'
// llms.txt anymore.
const ALL_PATTERN_IDS = [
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
  "static_anonymous_html",
  "feedback_loop_endpoint",
  "intent_signature_matching",
  "speculative_execution_dry_run",
  "machine_readable_reputation_surface",
  "composable_graph_export",
  "behavioral_profile_risk_posture",
  "zero_context_invocation",
];

describe("OpenAPI surface integration", () => {
  it("includes all surface-contributed paths in /api/openapi.json", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    const paths = Object.keys(spec.paths);

    for (const expected of EXPECTED_SURFACE_PATHS) {
      expect(paths).toContain(expected);
    }
  });

  it("has at least 34 total paths (core + remaining surface)", async () => {
    // Path count drops after billing/wallet surfaces moved to lib/account.
    const res = await app.request("/api/openapi.json");
    const spec = await res.json();
    const pathCount = Object.keys(spec.paths).length;
    expect(pathCount).toBeGreaterThanOrEqual(34);
  });

  it("includes the surface-driven tags polls still owns", async () => {
    const res = await app.request("/api/openapi.json");
    const spec = await res.json();
    const tagNames = spec.tags.map((t: { name: string }) => t.name);
    expect(tagNames).toContain("Agent Discovery");
    expect(tagNames).toContain("Developer Tools");
    expect(tagNames).toContain("Analytics");
    expect(tagNames).toContain("Invocation");
    expect(tagNames).toContain("Surfaces");
    // The "Payment" tag moved to the account service with the
    // checkout/deposit/balance/wallet endpoints; polls no longer declares it.
    expect(tagNames).not.toContain("Payment");
  });
});

describe("llms.txt surface listing", () => {
  it("contains Discovery & Interaction Surfaces section", async () => {
    const res = await app.request("/llms.txt");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Discovery & Interaction Surfaces");
  });

  it("lists all polls-owned pattern_ids", async () => {
    const res = await app.request("/llms.txt");
    const text = await res.text();
    for (const id of ALL_PATTERN_IDS) {
      expect(text).toContain(id);
    }
  });

  it("includes category headings", async () => {
    const res = await app.request("/llms.txt");
    const text = await res.text();
    expect(text).toContain("### Standard");
    expect(text).toContain("### Emerging");
    expect(text).toContain("### Speculative");
  });
});

describe("llms-full.txt surface listing", () => {
  it("contains Discovery & Interaction Surfaces section", async () => {
    const res = await app.request("/llms-full.txt");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Discovery & Interaction Surfaces");
  });
});
