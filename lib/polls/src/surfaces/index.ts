// Import all surface modules to trigger self-registration.
// Each module calls registerSurface() on import.

// Phase 1: Standard patterns
import "./canonical_api_surface.js";
import "./mcp_tool_surface.js";
import "./cli_wrapper.js";
import "./typed_client_download_surface.js";
import "./a2a_delegation_surface.js";
import "./react_web_ui.js";
import "./installable_client_libraries.js";
import "./package_registry_presence.js";
import "./robots_txt_surface.js";
import "./sitemap_xml_surface.js";

// Phase 2: Emerging patterns
import "./schema_first_routing_descriptions.js";
import "./discovery_metadata_cards.js";
import "./llms_txt_and_markdown_docs_surface.js";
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
import "./mcp_tool_annotations_surface.js";
import "./schema_org_webapi_surface.js";
import "./asyncapi_event_api_surface.js";

// Phase 3: Speculative patterns
import "./feedback_loop_endpoint.js";
import "./intent_signature_matching.js";
import "./speculative_execution_dry_run.js";
import "./machine_readable_reputation_surface.js";
import "./composable_graph_export.js";
import "./behavioral_profile_risk_posture.js";
import "./free_unauthenticated_quick_poll.js";
import "./zero_context_invocation.js";
import "./webmcp_surface.js";
import "./web_bot_auth_surface.js";

// Phase 4: Payment & Identity — all billing/wallet surfaces moved to the account
// service (account.eloquentanalytics.com): stripe_checkout, x402_deposit,
// siwe_wallet_auth, billing_balance, free_trial_credits, prepaid_api_key,
// oauth_discovery. polls no longer mounts customer-facing billing endpoints.
