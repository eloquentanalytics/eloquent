# Surface spec index

One spec file per `pattern_id`. Reference as `surface:<pattern_id>` → `spec/<pattern_id>.md`.

Cross-cutting docs: `SPEC.md` (library protocol), `website.md` (site wiring), `moderation.md` (gate — not a surface), `auth.md` (platform auth module — bearer keys, OIDC sessions, web gate, account write client).

| pattern_id | status | tier | task | spec |
| --- | --- | --- | --- | --- |
| `a2a_agent_card` | shipped | builtin | — | [a2a_agent_card.md](./a2a_agent_card.md) |
| `a2a_delegation_surface` | shipped | routing | 63 | [a2a_delegation_surface.md](./a2a_delegation_surface.md) |
| `agent_homepage` | shipped | builtin | — | [agent_homepage.md](./agent_homepage.md) |
| `agent_skills_index_surface` | shipped | routing | 55 | [agent_skills_index_surface.md](./agent_skills_index_surface.md) |
| `api_catalog` | shipped | builtin | — | [api_catalog.md](./api_catalog.md) |
| `behavioral_profile_risk_posture` | shipped | routing | 54 | [behavioral_profile_risk_posture.md](./behavioral_profile_risk_posture.md) |
| `billing_balance_surface` | shipped | account-federated | 72 | [billing_balance_surface.md](./billing_balance_surface.md) |
| `composable_graph_export` | shipped | routing | 57 | [composable_graph_export.md](./composable_graph_export.md) |
| `cost_aware_invocation` | shipped | routing | 64 | [cost_aware_invocation.md](./cost_aware_invocation.md) |
| `discovery_metadata_cards` | shipped | routing | 50 | [discovery_metadata_cards.md](./discovery_metadata_cards.md) |
| `feedback_loop_endpoint` | shipped | service-light | 69 | [feedback_loop_endpoint.md](./feedback_loop_endpoint.md) |
| `free_unauthenticated_invocation` | shipped | routing | 67 | [free_unauthenticated_invocation.md](./free_unauthenticated_invocation.md) |
| `human_homepage` | shipped | builtin | — | [human_homepage.md](./human_homepage.md) |
| `intent_signature_matching` | shipped | routing | 56 | [intent_signature_matching.md](./intent_signature_matching.md) |
| `link_headers` | shipped | builtin | — | [link_headers.md](./link_headers.md) |
| `llms_txt` | shipped | builtin | — | [llms_txt.md](./llms_txt.md) |
| `machine_readable_recovery_guidance` | shipped | routing | 52 | [machine_readable_recovery_guidance.md](./machine_readable_recovery_guidance.md) |
| `machine_readable_reputation_surface` | shipped | routing | 53 | [machine_readable_reputation_surface.md](./machine_readable_reputation_surface.md) |
| `markdown_negotiation_surface` | shipped | routing | 60 | [markdown_negotiation_surface.md](./markdown_negotiation_surface.md) |
| `mcp_server_card` | shipped | builtin | — | [mcp_server_card.md](./mcp_server_card.md) |
| `model_variant_seo_surface` | shipped | service-light | 71 | [model_variant_seo_surface.md](./model_variant_seo_surface.md) |
| `oauth_discovery` | shipped | builtin | — | [oauth_discovery.md](./oauth_discovery.md) |
| `robots_txt` | shipped | builtin | — | [robots_txt.md](./robots_txt.md) |
| `schema_first_routing_descriptions` | shipped | routing | 51 | [schema_first_routing_descriptions.md](./schema_first_routing_descriptions.md) |
| `sdk_generated_examples_and_quickstarts` | shipped | routing | 58 | [sdk_generated_examples_and_quickstarts.md](./sdk_generated_examples_and_quickstarts.md) |
| `site_tool_invocation` | shipped | site | — | [site_tool_invocation.md](./site_tool_invocation.md) |
| `sitemap_xml` | shipped | builtin | — | [sitemap_xml.md](./sitemap_xml.md) |
| `siwe_wallet_auth_surface` | shipped | account-federated | 75 | [siwe_wallet_auth_surface.md](./siwe_wallet_auth_surface.md) |
| `speculative_execution_dry_run` | shipped | routing | 59 | [speculative_execution_dry_run.md](./speculative_execution_dry_run.md) |
| `static_anonymous_html` | shipped | routing | 65 | [static_anonymous_html.md](./static_anonymous_html.md) |
| `streaming_status_partial_progress` | shipped | service-bound | 76 | [streaming_status_partial_progress.md](./streaming_status_partial_progress.md) |
| `stripe_checkout_surface` | shipped | account-federated | 73 | [stripe_checkout_surface.md](./stripe_checkout_surface.md) |
| `tool_execution_service` | shipped | routing | 66 | [tool_execution_service.md](./tool_execution_service.md) |
| `user_home_mirror_skills` | shipped | service-light | 70 | [user_home_mirror_skills.md](./user_home_mirror_skills.md) |
| `web_bot_auth_surface` | shipped | routing | 61 | [web_bot_auth_surface.md](./web_bot_auth_surface.md) |
| `webmcp_surface` | shipped | routing | 62 | [webmcp_surface.md](./webmcp_surface.md) |
| `x402_deposit_surface` | shipped | account-federated | 74 | [x402_deposit_surface.md](./x402_deposit_surface.md) |
| `zero_context_invocation` | shipped | routing | 68 | [zero_context_invocation.md](./zero_context_invocation.md) |

Total: 38 surfaces (38 shipped, 0 pending).
