/**
 * Surface registration for lib/polls (debulk_4 #6, #7, #9).
 *
 * Every surface module — metadata-only (Category-A), document (Category-B),
 * custom-route (Category-C), header (Category-D), and declaration-only
 * (Category-E) — exports a neutral registration object: a neutral
 * `SurfaceRegistration` for mount-less surfaces, or a polls
 * `HonoSurfaceRegistration` for the ones carrying a `mount(app: Hono)` closure.
 * NOTHING self-registers at import time. They are gathered into the explicit
 * arrays below and registered here in one place. This makes the registration
 * list visible and explicit, matching the pattern `lib/surfaces` already uses
 * for its own `builtinSurfaces` array.
 *
 * Document surfaces are built by `documentSurfaceRegistration` (the polls
 * adapter over the shared `documentSurface` factory) and exported as
 * `xxxSurface` objects, the same exported-object form the custom-route and
 * metadata-only modules use.
 *
 * Because the catalog (`/api/surfaces`, `llms.txt`, OpenAPI) renders in
 * registration order, the final `applyCanonicalOrder` call pins the registry to
 * the exact original sequence so the catalog output is byte-identical regardless
 * of the array ordering below.
 */

import { registerSurface, applyCanonicalOrder } from "./registry.js";

// ---------------------------------------------------------------------------
// Explicit registration arrays. Every module exports a neutral registration
// object (metadata-only and declaration-only export a neutral
// `SurfaceRegistration`; document, custom-route, and header surfaces export a
// polls `HonoSurfaceRegistration` carrying a `mount(app: Hono)` closure). They
// are registered below — nothing self-registers at import time.
//
// Payment & Identity: all billing/wallet surfaces moved to the account service
// (account.eloquentanalytics.com). polls no longer mounts customer-facing
// billing or wallet endpoints.
// ---------------------------------------------------------------------------

// Cat-B: document surfaces — neutral HonoSurfaceRegistration objects built by
// documentSurfaceRegistration (over the shared documentSurface factory).
import { robotsTxtSurface } from "./robots_txt_surface.js";
import { sitemapXmlSurface } from "./sitemap_xml_surface.js";
import { schemaFirstRoutingDescriptionsSurface } from "./schema_first_routing_descriptions.js";
import { discoveryMetadataCardsSurface } from "./discovery_metadata_cards.js";
import { machineReadableRecoveryGuidanceSurface } from "./machine_readable_recovery_guidance.js";
import { apiCatalogSurface } from "./api_catalog_surface.js";
import { mcpServerCardSurface } from "./mcp_server_card_surface.js";
import { agentSkillsIndexSurface } from "./agent_skills_index_surface.js";
import { a2aAgentCardAliasSurface } from "./a2a_agent_card_alias_surface.js";
import { asyncapiEventApiSurface } from "./asyncapi_event_api_surface.js";
import { behavioralProfileRiskPostureSurface } from "./behavioral_profile_risk_posture.js";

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

// Cat-C: custom-route surfaces — neutral HonoSurfaceRegistration objects.
import { a2aDelegationSurface } from "./a2a_delegation_surface.js";
import { composableGraphExportSurface } from "./composable_graph_export.js";
import { contentSignalHttpHeaderSurface } from "./content_signal_http_header_surface.js";
import { costAwareInvocationSurface } from "./cost_aware_invocation.js";
import { feedbackLoopEndpointSurface } from "./feedback_loop_endpoint.js";
import { idempotencyKeyRetrySafetySurface } from "./idempotency_key_retry_safety_surface.js";
import { intentSignatureMatchingSurface } from "./intent_signature_matching.js";
import { linkHeadersSurface } from "./link_headers_surface.js";
import { machineReadableReputationSurface } from "./machine_readable_reputation_surface.js";
import { markdownNegotiationSurface } from "./markdown_negotiation_surface.js";
import { markdownTokenBudgetHeaderSurface } from "./markdown_token_budget_header_surface.js";
import { modelVariantSeoSurface } from "./model_variant_seo_surface.js";
import { ratelimitQuotaHeadersSurface } from "./ratelimit_quota_headers_surface.js";
import { sdkGeneratedExamplesSurface } from "./sdk_generated_examples_and_quickstarts.js";
import { speculativeExecutionDryRunSurface } from "./speculative_execution_dry_run.js";
import { staticAnonymousHtmlSurface } from "./static_anonymous_html.js";
import { streamingStatusPartialProgressSurface } from "./streaming_status_partial_progress.js";
import { typedClientDownloadSurface } from "./typed_client_download_surface.js";
import { userHomeMirrorSkillsSurface } from "./user_home_mirror_skills.js";
import { webBotAuthSurface } from "./web_bot_auth_surface.js";
import { webmcpSurface } from "./webmcp_surface.js";

// Document surfaces (Cat-B), registered in the same order they previously
// self-registered (Phase 1 → Phase 3) so the catalog ordering is unchanged.
const documentSurfaces = [
  // Phase 1: Standard patterns
  robotsTxtSurface,
  sitemapXmlSurface,
  // Phase 2: Emerging patterns
  schemaFirstRoutingDescriptionsSurface,
  discoveryMetadataCardsSurface,
  machineReadableRecoveryGuidanceSurface,
  apiCatalogSurface,
  mcpServerCardSurface,
  agentSkillsIndexSurface,
  a2aAgentCardAliasSurface,
  asyncapiEventApiSurface,
  // Phase 3: Speculative patterns
  behavioralProfileRiskPostureSurface,
];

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

// Custom-route surfaces, registered in the same order they previously
// self-registered (Phase 1 → Phase 3) so the catalog ordering is unchanged.
const customRouteSurfaces = [
  // Phase 1: Standard patterns
  typedClientDownloadSurface,
  a2aDelegationSurface,
  // Phase 2: Emerging patterns
  userHomeMirrorSkillsSurface,
  streamingStatusPartialProgressSurface,
  costAwareInvocationSurface,
  sdkGeneratedExamplesSurface,
  linkHeadersSurface,
  markdownNegotiationSurface,
  modelVariantSeoSurface,
  staticAnonymousHtmlSurface,
  ratelimitQuotaHeadersSurface,
  idempotencyKeyRetrySafetySurface,
  contentSignalHttpHeaderSurface,
  markdownTokenBudgetHeaderSurface,
  // Phase 3: Speculative patterns
  feedbackLoopEndpointSurface,
  intentSignatureMatchingSurface,
  speculativeExecutionDryRunSurface,
  machineReadableReputationSurface,
  composableGraphExportSurface,
  webmcpSurface,
  webBotAuthSurface,
];

for (const reg of documentSurfaces) {
  registerSurface(reg);
}

for (const reg of metadataSurfaces) {
  registerSurface(reg);
}

for (const reg of customRouteSurfaces) {
  registerSurface(reg);
}

// ---------------------------------------------------------------------------
// Canonical catalog order
//
// The catalog (`/api/surfaces`, `llms.txt`, OpenAPI) renders in registration
// order. The explicit arrays above register the document, metadata-only, and
// custom-route surfaces in that sequence, which does not match the historical
// catalog order. Pin it back to the exact original order so the catalog output
// stays byte-identical. This is pure reordering — no surface is added, removed,
// or changed.
// ---------------------------------------------------------------------------
const CANONICAL_SURFACE_ORDER = [
  "typed_client_download",
  "a2a_delegation_surface",
  "robots_txt_surface",
  "sitemap_xml_surface",
  "schema_first_routing_descriptions",
  "discovery_metadata_cards",
  "user_home_mirror_skills",
  "machine_readable_recovery_guidance",
  "streaming_status_partial_progress",
  "cost_aware_invocation",
  "sdk_generated_examples_and_quickstarts",
  "link_headers_surface",
  "markdown_negotiation_surface",
  "api_catalog_surface",
  "mcp_server_card_surface",
  "agent_skills_index_surface",
  "model_variant_seo_surface",
  "static_anonymous_html",
  "ratelimit_quota_headers_surface",
  "idempotency_key_retry_safety_surface",
  "content_signal_http_header_surface",
  "markdown_token_budget_header_surface",
  "a2a_agent_card_alias_surface",
  "asyncapi_event_api_surface",
  "feedback_loop_endpoint",
  "intent_signature_matching",
  "speculative_execution_dry_run",
  "machine_readable_reputation_surface",
  "composable_graph_export",
  "behavioral_profile_risk_posture",
  "webmcp_surface",
  "web_bot_auth_surface",
  "canonical_api_surface",
  "mcp_tool_surface",
  "cli_wrapper",
  "react_web_ui",
  "installable_client_libraries",
  "package_registry_presence",
  "llms_txt_and_markdown_docs_surface",
  "mcp_tool_annotations_surface",
  "schema_org_webapi_surface",
  "free_unauthenticated_quick_poll",
  "zero_context_invocation",
];

applyCanonicalOrder(CANONICAL_SURFACE_ORDER);
