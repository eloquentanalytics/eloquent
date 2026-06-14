/**
 * Surface registration for lib/polls (debulk_4 #6).
 *
 * Two registration paths:
 *
 * 1. Category-B (document), Category-C (custom-route), and Category-D
 *    (header/middleware) modules are **self-registering side-effect imports** —
 *    they call `registerDocumentSurface` or `registerSurface` at import time.
 *    These modules are untouched by the metadata sweep.
 *
 * 2. Category-A (metadata-only) and Category-E (declaration-only) modules now
 *    export a plain `SurfaceRegistration` object instead of calling
 *    `registerSurface` themselves. They are gathered into the explicit array
 *    below and registered here in one place. This makes the registration list
 *    visible and explicit, matching the pattern `lib/surfaces` already uses for
 *    its own `builtinSurfaces` array.
 */

import { registerSurface } from "./registry.js";

// ---------------------------------------------------------------------------
// Category-B/C/D: self-registering side-effect imports (order preserved)
// ---------------------------------------------------------------------------

// Phase 1: Standard patterns — document + custom-route surfaces
import "./typed_client_download_surface.js";
import "./a2a_delegation_surface.js";
import "./robots_txt_surface.js";
import "./sitemap_xml_surface.js";

// Phase 2: Emerging patterns — document + header surfaces
import "./schema_first_routing_descriptions.js";
import "./discovery_metadata_cards.js";
import "./user_home_mirror_skills.js";
import "./machine_readable_recovery_guidance.js";
import "./streaming_status_partial_progress.js";
import "./cost_aware_invocation.js";
import "./sdk_generated_examples_and_quickstarts.js";
import "./link_headers_surface.js";
import "./markdown_negotiation_surface.js";
import "./api_catalog_surface.js";
import "./mcp_server_card_surface.js";
import "./agent_skills_index_surface.js";
import "./model_variant_seo_surface.js";
import "./static_anonymous_html.js";
import "./ratelimit_quota_headers_surface.js";
import "./idempotency_key_retry_safety_surface.js";
import "./content_signal_http_header_surface.js";
import "./markdown_token_budget_header_surface.js";
import "./a2a_agent_card_alias_surface.js";
import "./asyncapi_event_api_surface.js";

// Phase 3: Speculative patterns — document + custom-route surfaces
import "./feedback_loop_endpoint.js";
import "./intent_signature_matching.js";
import "./speculative_execution_dry_run.js";
import "./machine_readable_reputation_surface.js";
import "./composable_graph_export.js";
import "./behavioral_profile_risk_posture.js";
import "./webmcp_surface.js";
import "./web_bot_auth_surface.js";

// Phase 4: Payment & Identity — all billing/wallet surfaces moved to the account
// service (account.eloquentanalytics.com). polls no longer mounts customer-facing
// billing or wallet endpoints.

// ---------------------------------------------------------------------------
// Category-A (metadata-only) + Category-E (declaration-only): explicit array
// ---------------------------------------------------------------------------

import { surface as canonicalApiSurface } from "./canonical_api_surface.js";
import { surface as cliWrapperSurface } from "./cli_wrapper.js";
import { surface as installableClientLibrariesSurface } from "./installable_client_libraries.js";
import { surface as llmsTxtSurface } from "./llms_txt_and_markdown_docs_surface.js";
import { surface as mcpToolAnnotationsSurface } from "./mcp_tool_annotations_surface.js";
import { surface as mcpToolSurface } from "./mcp_tool_surface.js";
import { surface as packageRegistryPresenceSurface } from "./package_registry_presence.js";
import { surface as reactWebUiSurface } from "./react_web_ui.js";
import { surface as schemaOrgWebApiSurface } from "./schema_org_webapi_surface.js";
import { surface as zeroContextInvocationSurface } from "./zero_context_invocation.js";
// Cat-E: has openapi but no mount; handleFreePoll/getOrCreateAnonymousUser still exported from the module
import { surface as freeUnauthenticatedQuickPollSurface } from "./free_unauthenticated_quick_poll.js";

const metadataSurfaces = [
  // Standard
  canonicalApiSurface,
  mcpToolSurface,
  cliWrapperSurface,
  reactWebUiSurface,
  installableClientLibrariesSurface,
  packageRegistryPresenceSurface,
  // Emerging
  llmsTxtSurface,
  mcpToolAnnotationsSurface,
  schemaOrgWebApiSurface,
  // Speculative
  freeUnauthenticatedQuickPollSurface,
  zeroContextInvocationSurface,
];

for (const reg of metadataSurfaces) {
  registerSurface(reg);
}
