#!/usr/bin/env node
/**
 * Generate lib/surfaces/spec/<pattern_id>.md from builtin surface metadata.
 * Run: node scripts/generate-surface-specs.mjs
 */
import { writeFileSync, readFileSync, readdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_DIR = join(ROOT, "spec");
const ELOQUENT_SRC = join(ROOT, "../../../eloquentsurfaces/src/surfaces");
const ELOQUENT_TEST = join(ROOT, "../../../eloquentsurfaces/test/surfaces");

// SHIPPED is derived at runtime from lib/surfaces' own builtinSurfaces (see main()).
// site_tool_invocation is force-added because it is shipped but lives in site/, not src/.
let SHIPPED = new Set(["site_tool_invocation"]);

const TASK_BY_ID = {
  discovery_metadata_cards: 50,
  schema_first_routing_descriptions: 51,
  machine_readable_recovery_guidance: 52,
  machine_readable_reputation_surface: 53,
  behavioral_profile_risk_posture: 54,
  agent_skills_index_surface: 55,
  intent_signature_matching: 56,
  composable_graph_export: 57,
  sdk_generated_examples_and_quickstarts: 58,
  speculative_execution_dry_run: 59,
  markdown_negotiation_surface: 60,
  web_bot_auth_surface: 61,
  webmcp_surface: 62,
  a2a_delegation_surface: 63,
  cost_aware_invocation: 64,
  static_anonymous_html: 65,
  tool_execution_service: 66,
  free_unauthenticated_invocation: 67,
  zero_context_invocation: 68,
  feedback_loop_endpoint: 69,
  user_home_mirror_skills: 70,
  model_variant_seo_surface: 71,
  billing_balance_surface: 72,
  stripe_checkout_surface: 73,
  x402_deposit_surface: 74,
  siwe_wallet_auth_surface: 75,
  streaming_status_partial_progress: 76,
};

const TIER_BY_ID = {
  // service-light: needs a tiny backend touch (in-memory store / extra tool fields)
  feedback_loop_endpoint: "service-light",
  user_home_mirror_skills: "service-light",
  model_variant_seo_surface: "service-light",
  // account-federated: HTTP served only from account.eloquentanalytics.com
  billing_balance_surface: "account-federated",
  stripe_checkout_surface: "account-federated",
  x402_deposit_surface: "account-federated",
  siwe_wallet_auth_surface: "account-federated",
  // service-bound: needs real long-running backend wiring
  streaming_status_partial_progress: "service-bound",
  // routing tier: ported builtins — config/registry only, no service-specific backend
  discovery_metadata_cards: "routing",
  schema_first_routing_descriptions: "routing",
  machine_readable_recovery_guidance: "routing",
  machine_readable_reputation_surface: "routing",
  behavioral_profile_risk_posture: "routing",
  agent_skills_index_surface: "routing",
  intent_signature_matching: "routing",
  composable_graph_export: "routing",
  sdk_generated_examples_and_quickstarts: "routing",
  speculative_execution_dry_run: "routing",
  markdown_negotiation_surface: "routing",
  web_bot_auth_surface: "routing",
  webmcp_surface: "routing",
  a2a_delegation_surface: "routing",
  cost_aware_invocation: "routing",
  static_anonymous_html: "routing",
  tool_execution_service: "routing",
  free_unauthenticated_invocation: "routing",
  zero_context_invocation: "routing",
};

/** project:eloquent wire tasks (billing surfaces → account). */
const WIRE_TASK_BY_ID = {
  billing_balance_surface: 87,
  stripe_checkout_surface: 88,
  x402_deposit_surface: 89,
  siwe_wallet_auth_surface: 90,
};

const ACCOUNT_FEDERATED_IDS = new Set(Object.keys(WIRE_TASK_BY_ID));

const HOST_NOTES = {
  feedback_loop_endpoint:
    "Library ships in-memory store; polls host should persist via backend handler.",
  user_home_mirror_skills:
    "Renders from collectTools(); host may need skill slug conventions in descriptors.",
  model_variant_seo_surface:
    "SEO pages from collectTools(); complete/polls need cost/capability fields on ToolDescriptor.",
  billing_balance_surface:
    "Balance and usage query. Served from account only; account holds billing authority.",
  stripe_checkout_surface:
    "Card-funded credit purchase. Served from account only; account owns the Stripe relationship.",
  x402_deposit_surface:
    "On-chain USDC deposit. Served from account only; see lib/account/spec/SPEC.md §6.6.",
  siwe_wallet_auth_surface:
    "Wallet sign-in and key management. Served from account only; see lib/account/spec/SPEC.md §14.",
  streaming_status_partial_progress: "SSE stub; real progress needs complete async queue bridge.",
  site_tool_invocation:
    "Site-only surface; wires list_surfaces and get_surface backend tools. See spec/website.md.",
};

function federationSection(id) {
  const wire = WIRE_TASK_BY_ID[id];
  const parts = [
    "## Federation (account authority)",
    "",
    "**Single origin.** The HTTP artifacts in this spec are served from the account deployment (`account.eloquentanalytics.com`), not from polls, complete, or other siblings.",
    "",
    "**Division of responsibility.** `lib/surfaces` defines the surface pattern (metadata, routing contract, telemetry). `lib/account` owns billing authority — identity, ledger, Stripe, x402, wallet auth.",
    "",
    "**No competing routes.** Sibling services must not expose the same billing artifacts on their own origins. Where those services advertise billing capabilities, discovery documents link to account URLs.",
    "",
    "**Acceptance.** An agent can perform this surface's operations against account; polls and complete do not offer parallel endpoints for the same operation.",
  ];
  if (wire) parts.push("", `Integration task: project:eloquent task ${wire} (epic task 86).`);
  return parts.join("\n");
}

function implBasename(patternId) {
  const files = readdirSync(ELOQUENT_SRC).filter((f) => f.endsWith(".ts") && f !== "index.ts");
  for (const f of files) {
    const text = readFileSync(join(ELOQUENT_SRC, f), "utf8");
    if (text.includes(`pattern_id: "${patternId}"`) || text.includes(`pattern_id:"${patternId}"`)) {
      return f.replace(/\.ts$/, "");
    }
  }
  return patternId;
}

function testFileFor(patternId) {
  if (!existsSync(ELOQUENT_TEST)) return null;
  for (const f of readdirSync(ELOQUENT_TEST)) {
    if (!f.endsWith(".test.ts")) continue;
    const head = readFileSync(join(ELOQUENT_TEST, f), "utf8").slice(0, 1200);
    if (
      head.includes(`pattern_id: ${patternId}`) ||
      head.includes(`@surface ${patternId}`) ||
      head.includes(`pattern_id === "${patternId}"`) ||
      head.includes(`describe("${patternId}"`)
    ) {
      return f;
    }
  }
  return null;
}

const SHIPPED_TEST = {
  robots_txt: "robots-txt-surface.test.ts",
  sitemap_xml: "sitemap-xml-surface.test.ts",
  oauth_discovery: "oauth-discovery-surface.test.ts",
  api_catalog: "api-catalog-surface.test.ts",
  mcp_server_card: "mcp-server-card-surface.test.ts",
  a2a_agent_card: "metadata-only-surfaces.test.ts",
  llms_txt: "metadata-only-surfaces.test.ts",
  link_headers: "link-headers-surface.test.ts",
  agent_homepage: "metadata-only-surfaces.test.ts",
  human_homepage: "metadata-only-surfaces.test.ts",
};

function bulletList(items) {
  return items.map((i) => `- ${i}`).join("\n");
}

function renderSpec(surface, extra = {}) {
  const m = surface.metadata;
  const id = m.pattern_id;
  const shipped = SHIPPED.has(id);
  const status = extra.status ?? (shipped ? "shipped" : "pending");
  const tier = TIER_BY_ID[id] ?? (status === "pending" ? "routing" : "builtin");
  const mountKind = surface.mount ? "active (mount)" : "declaration-only (no mount)";
  const implBase = extra.implBase ?? implBasename(id);
  const implPath =
    extra.implPath ?? (shipped ? `src/surfaces/${implBase}.ts` : `src/surfaces/${implBase}.ts`);
  const testFile = extra.testFile ?? SHIPPED_TEST[id] ?? testFileFor(id);
  const testPath = extra.testPath ?? (testFile ? `test/surfaces/${testFile}` : "— (port test from upstream)");
  const upstream = extra.upstream ?? `../../../eloquentsurfaces/src/surfaces/${implBase}.ts`;
  const task = extra.task ?? TASK_BY_ID[id];
  const hostNote = HOST_NOTES[id];

  const lines = [
    `# surface:${id}`,
    "",
    `> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.`,
    "",
    "## Status",
    "",
    `- **status:** ${status}`,
    `- **tier:** ${tier}`,
    `- **registration:** ${mountKind}`,
    "",
    "## Metadata",
    "",
    `| field | value |`,
    `| --- | --- |`,
    `| pattern_id | \`${id}\` |`,
    `| category | ${m.category} |`,
    `| user_types | ${m.user_types.join(", ")} |`,
    "",
    "### description",
    "",
    m.description,
    "",
    "### user_story",
    "",
    m.user_story,
    "",
    "### artifacts",
    "",
    bulletList(m.artifacts),
    "",
    "### detection_rule",
    "",
    m.detection_rule,
    "",
  ];

  if (m.standard_refs?.length) {
    lines.push("### standard_refs", "", bulletList(m.standard_refs), "");
  }

  lines.push(
    "## Routing contract",
    "",
    `- **shape:** ${mountKind}`,
    `- **tools:** ${surface.tools ? (Array.isArray(surface.tools) ? surface.tools.join(", ") : "see impl") : "none (document surface or generic dispatch)"}`,
    `- **openapi:** ${surface.openapi ? "yes — see impl \`openapi\` field" : "no"}`,
    "",
    "## Cross-refs",
    "",
    `| leg | path |`,
    `| --- | --- |`,
    `| spec | \`spec/${id}.md\` (this file) |`,
    `| impl | \`${implPath}\` |`,
    `| test | \`${testPath}\` |`,
  );

  if (task) lines.push(`| task | project:eloquent port task ${task} |`);
  const wireTask = WIRE_TASK_BY_ID[id];
  if (wireTask) lines.push(`| wire task | project:eloquent task ${wireTask} |`);
  if (upstream && status !== "shipped") {
    lines.push(`| upstream | \`${upstream}\` |`);
  }

  if (ACCOUNT_FEDERATED_IDS.has(id)) {
    lines.push("", federationSection(id));
  }

  lines.push(
    "",
    "## Host notes",
    "",
    hostNote ??
      (tier === "routing" || tier === "builtin"
        ? "Config/registry only — no service-specific backend wiring."
        : tier === "account-federated"
          ? "Account-federated — see Federation section above."
          : "See tier notes in parent task 53."),
    "",
    "## See also",
    "",
    "- Library protocol: `spec/SPEC.md`",
    "- Site wiring: `spec/website.md`",
    "",
  );

  return lines.join("\n");
}

async function main() {
  const { builtinSurfaces } = await import(join(ROOT, "dist/surfaces/index.js"));
  const { builtinSurfaces: allBuiltins } = await import(
    "file:///Users/philipodonnell/Projects/eloquentsurfaces/dist/surfaces/index.js"
  );

  // SHIPPED is whatever lib/surfaces' builtinSurfaces actually exports right now.
  // Surfaces visible only via the upstream allBuiltins remain "pending".
  for (const s of builtinSurfaces) SHIPPED.add(s.metadata.pattern_id);

  // Account-federated surfaces ship via lib/surfaces (exported by name) but are
  // intentionally NOT in builtinSurfaces — hosts that need them opt in by
  // calling registerSurface(billingBalanceSurface) etc. They are "shipped",
  // not "pending".
  for (const [id, tier] of Object.entries(TIER_BY_ID)) {
    if (tier === "account-federated") SHIPPED.add(id);
  }

  const byId = new Map();
  for (const s of allBuiltins) byId.set(s.metadata.pattern_id, s);
  for (const s of builtinSurfaces) byId.set(s.metadata.pattern_id, s);

  const siteTool = {
    metadata: {
      pattern_id: "site_tool_invocation",
      category: "standard",
      user_types: ["coding_agent"],
      description: "HTTP endpoints for querying the surface catalog programmatically",
      user_story:
        "As an agent, I POST to /api/tools/list_surfaces or /api/tools/get_surface to query the catalog, because these traced tool endpoints let me discover and inspect every surface the site exposes.",
      artifacts: ["POST /api/tools/list_surfaces", "POST /api/tools/get_surface"],
      detection_rule: "POST request to /api/tools/list_surfaces or /api/tools/get_surface",
    },
    tools: ["list_surfaces", "get_surface"],
    openapi: {},
    mount: () => {},
  };
  byId.set("site_tool_invocation", siteTool);

  const ids = [...byId.keys()].sort();
  const readmeRows = [];

  for (const id of ids) {
    const surface = byId.get(id);
    const extra =
      id === "site_tool_invocation"
        ? {
            status: "shipped",
            tier: "site",
            implPath: "site/surfaces/site_tool_invocation.ts",
            testPath: "—",
            upstream: null,
          }
        : {};
    const md = renderSpec(surface, extra);
    writeFileSync(join(SPEC_DIR, `${id}.md`), md);
    const shipped = SHIPPED.has(id) || id === "site_tool_invocation";
    readmeRows.push({
      id,
      status: shipped ? "shipped" : "pending",
      tier: TIER_BY_ID[id] ?? (id === "site_tool_invocation" ? "site" : shipped ? "builtin" : "routing"),
      task: TASK_BY_ID[id] ?? "—",
      spec: `spec/${id}.md`,
    });
  }

  const readme = [
    "# Surface spec index",
    "",
    "One spec file per `pattern_id`. Reference as `surface:<pattern_id>` → `spec/<pattern_id>.md`.",
    "",
    "Cross-cutting docs: `SPEC.md` (library protocol), `website.md` (site wiring), `moderation.md` (gate — not a surface).",
    "",
    "| pattern_id | status | tier | task | spec |",
    "| --- | --- | --- | --- | --- |",
    ...readmeRows.map(
      (r) => `| \`${r.id}\` | ${r.status} | ${r.tier} | ${r.task} | [${r.id}.md](./${r.id}.md) |`,
    ),
    "",
    `Total: ${readmeRows.length} surfaces (${readmeRows.filter((r) => r.status === "shipped").length} shipped, ${readmeRows.filter((r) => r.status === "pending").length} pending).`,
    "",
  ].join("\n");

  writeFileSync(join(SPEC_DIR, "README.md"), readme);
  console.log(`Wrote ${ids.length} spec files + README.md`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
