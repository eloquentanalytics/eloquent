/**
 * Library-shipped, backend-agnostic surfaces. Exposed as an EXPLICIT array (NOT
 * import-for-side-effect) so mount order is deterministic and the `enable`
 * allowlist can filter them. A host spreads these alongside its own surfaces and
 * registers each via registerSurface().
 */

// Phase 1: Original builtins
import { a2aAgentCardSurface } from "./a2a_agent_card.js";
import { agentHomepageSurface } from "./agent_homepage.js";
import { apiCatalogSurface } from "./api_catalog.js";
import { humanHomepageSurface } from "./human_homepage.js";
import { linkHeadersSurface } from "./link_headers.js";
import { llmsTxtSurface } from "./llms_txt.js";
import { mcpServerCardSurface } from "./mcp_server_card.js";
import { oauthDiscoverySurface } from "./oauth_discovery.js";
import { robotsTxtSurface } from "./robots_txt.js";
import { sitemapXmlSurface } from "./sitemap_xml.js";

// Phase 2: Batch 1 — Pure document surfaces
import { agentSkillsIndexSurface } from "./agent_skills_index_surface.js";
import { behavioralProfileRiskPostureSurface } from "./behavioral_profile_risk_posture.js";
import { discoveryMetadataCardsSurface } from "./discovery_metadata_cards.js";
import { machineReadableRecoveryGuidanceSurface } from "./machine_readable_recovery_guidance.js";
import { machineReadableReputationSurface } from "./machine_readable_reputation_surface.js";
import { schemaFirstRoutingDescriptionsSurface } from "./schema_first_routing_descriptions.js";

// Phase 3: Batch 2 — Interactive surfaces
import { composableGraphExportSurface } from "./composable_graph_export.js";
import { costAwareInvocationSurface } from "./cost_aware_invocation.js";
import { feedbackLoopEndpointSurface } from "./feedback_loop_endpoint.js";
import { intentSignatureMatchingSurface } from "./intent_signature_matching.js";
import { sdkGeneratedExamplesSurface } from "./sdk_generated_examples_and_quickstarts.js";
import { speculativeExecutionDryRunSurface } from "./speculative_execution_dry_run.js";

// Phase 4: Batch 3 — Browser/middleware surfaces
import { a2aDelegationSurface } from "./a2a_delegation_surface.js";
import { markdownNegotiationSurface } from "./markdown_negotiation_surface.js";
import { webBotAuthSurface } from "./web_bot_auth_surface.js";
import { webmcpSurface } from "./webmcp_surface.js";

// Phase 5: Batch 5 — Heavy surfaces (declaration-only or lightweight)
import { freeUnauthenticatedInvocationSurface } from "./free_unauthenticated_invocation.js";
import { modelVariantSeoSurface } from "./model_variant_seo_surface.js";
import { staticAnonymousHtmlSurface } from "./static_anonymous_html.js";
import { streamingStatusPartialProgressSurface } from "./streaming_status_partial_progress.js";
import { toolExecutionServiceSurface } from "./tool_execution_service.js";
import { userHomeMirrorSkillsSurface } from "./user_home_mirror_skills.js";
import { zeroContextInvocationSurface } from "./zero_context_invocation.js";

// Phase 6: Batch 4 — Payment layer
import { billingBalanceSurface } from "./billing_balance_surface.js";
import { siweWalletAuthSurface } from "./siwe_wallet_auth_surface.js";
import { stripeCheckoutSurface } from "./stripe_checkout_surface.js";
import { x402DepositSurface } from "./x402_deposit_surface.js";

import type { SurfaceRegistration } from "../types.js";

export {
  a2aAgentCardSurface,
  a2aDelegationSurface,
  agentHomepageSurface,
  agentSkillsIndexSurface,
  apiCatalogSurface,
  behavioralProfileRiskPostureSurface,
  billingBalanceSurface,
  composableGraphExportSurface,
  costAwareInvocationSurface,
  discoveryMetadataCardsSurface,
  feedbackLoopEndpointSurface,
  freeUnauthenticatedInvocationSurface,
  humanHomepageSurface,
  intentSignatureMatchingSurface,
  linkHeadersSurface,
  llmsTxtSurface,
  machineReadableRecoveryGuidanceSurface,
  machineReadableReputationSurface,
  markdownNegotiationSurface,
  mcpServerCardSurface,
  modelVariantSeoSurface,
  oauthDiscoverySurface,
  robotsTxtSurface,
  schemaFirstRoutingDescriptionsSurface,
  sdkGeneratedExamplesSurface,
  sitemapXmlSurface,
  siweWalletAuthSurface,
  speculativeExecutionDryRunSurface,
  staticAnonymousHtmlSurface,
  streamingStatusPartialProgressSurface,
  stripeCheckoutSurface,
  toolExecutionServiceSurface,
  userHomeMirrorSkillsSurface,
  webBotAuthSurface,
  webmcpSurface,
  x402DepositSurface,
  zeroContextInvocationSurface,
};

export const builtinSurfaces: SurfaceRegistration[] = [
  robotsTxtSurface,
  sitemapXmlSurface,
  oauthDiscoverySurface,
  apiCatalogSurface,
  mcpServerCardSurface,
  a2aAgentCardSurface,
  llmsTxtSurface,
  linkHeadersSurface,
  agentHomepageSurface,
  humanHomepageSurface,
  // Batch 1 — Pure document surfaces
  agentSkillsIndexSurface,
  behavioralProfileRiskPostureSurface,
  discoveryMetadataCardsSurface,
  schemaFirstRoutingDescriptionsSurface,
  machineReadableRecoveryGuidanceSurface,
  machineReadableReputationSurface,
  // Batch 2 — Interactive surfaces
  composableGraphExportSurface,
  costAwareInvocationSurface,
  feedbackLoopEndpointSurface,
  intentSignatureMatchingSurface,
  sdkGeneratedExamplesSurface,
  speculativeExecutionDryRunSurface,
  // Batch 3 — Browser/middleware surfaces
  a2aDelegationSurface,
  markdownNegotiationSurface,
  webBotAuthSurface,
  webmcpSurface,
  // Batch 5 — Heavy surfaces
  freeUnauthenticatedInvocationSurface,
  modelVariantSeoSurface,
  staticAnonymousHtmlSurface,
  streamingStatusPartialProgressSurface,
  toolExecutionServiceSurface,
  userHomeMirrorSkillsSurface,
  zeroContextInvocationSurface,
  // Batch 4 — Payment layer
  billingBalanceSurface,
  siweWalletAuthSurface,
  stripeCheckoutSurface,
  x402DepositSurface,
];
