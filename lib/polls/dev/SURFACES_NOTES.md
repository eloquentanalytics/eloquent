# Surfaces Inventory

Master tracker for all implemented and planned interaction surfaces.
Updated: 2026-04-26

**Legend:** `[DONE]` = deployed to production, `[TODO]` = not yet implemented

---

# Implemented Surfaces

## 1. canonical_api_surface [DONE]

**Goal:** Expose a standard REST API for creating and running polls via OpenAPI 3.1
**Issue:** No machine-readable API endpoint for agents to discover and invoke
**How to implement:**
- Serve `POST /api/poll` accepting JSON with `question`, `options`, `preset`, `confidence_threshold`, `max_cost_usd`
- Serve `GET /api/results/:id` for retrieving poll results
- Serve `GET /api/openapi.json` with a valid OpenAPI 3.1 specification document
- All endpoints return JSON with consistent error shapes
**Resources:** [OpenAPI 3.1 Specification](https://spec.openapis.org/oas/v3.1.1.html)
**Skill:** `src/surfaces/canonical_api_surface.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 2. mcp_tool_surface [DONE]

**Goal:** Expose MCP tools via Streamable HTTP so MCP-native agents can invoke polls
**Issue:** No Model Context Protocol server for tool-calling agents
**How to implement:**
- Serve `POST /api/mcp` as a Streamable HTTP MCP transport
- Register tools: `poll_question`, `get_poll_result`, `get_balance`
- Each tool has `name`, `description`, `inputSchema` (JSON Schema)
- Support JSON-RPC 2.0 messages: `tools/list`, `tools/call`
- Authenticate via Bearer token in Authorization header
**Resources:** [Model Context Protocol Specification](https://modelcontextprotocol.io/specification/2025-06-18)
**Skill:** `src/surfaces/mcp_tool_surface.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 3. cli_wrapper [DONE]

**Goal:** Let agents and developers run polls from the terminal
**Issue:** No CLI binary for shell-based workflows
**How to implement:**
- Publish `npx eloquentpolls` CLI that wraps the REST API
- Support `poll`, `result`, `balance` subcommands
- Accept `--question`, `--options`, `--preset` flags
- Output JSON to stdout for piping
**Resources:** npm CLI packaging conventions
**Skill:** `src/surfaces/cli_wrapper.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 4. a2a_delegation_surface [DONE]

**Goal:** Support Google's Agent-to-Agent protocol for inter-agent task delegation
**Issue:** No A2A agent card for agent-to-agent discovery
**How to implement:**
- Serve `GET /.well-known/agent.json` with A2A agent card containing `name`, `description`, `url`, `version`, `capabilities`, `authentication`, `defaultInputModes`, `defaultOutputModes`, `skills` array
- Serve `POST /api/a2a/tasks/send` for task submission
- Return JSON with `Content-Type: application/json`
**Resources:** [A2A Protocol Specification](https://a2a-protocol.org/latest/specification/)
**Skill:** `src/surfaces/a2a_delegation_surface.ts`
**Test:** `tests/unit/surfaces/a2a-delegation-surface.test.ts`

---

## 5. react_web_ui [DONE]

**Goal:** Provide a human-friendly web dashboard for running polls and managing billing
**Issue:** No browser UI for humans to interact with the service
**How to implement:**
- Serve `/dashboard` with authenticated poll creation form
- Serve `/result/:id` for viewing poll results
- Serve `/pricing` for credit purchase via Stripe
- Use session cookies for browser auth
**Resources:** Hono static file serving, Auth0 session management
**Skill:** `src/surfaces/react_web_ui.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 6. installable_client_libraries [DONE]

**Goal:** Provide a typed TypeScript SDK wrapping the REST API
**Issue:** No SDK for programmatic integration
**How to implement:**
- Publish `eloquentpolls` npm package with `EloquentPoll` class
- Methods: `poll()`, `getResult()`, `getBalance()`
- Export types: `PollRequest`, `PollResult`, `BalanceResponse`
- Include JSDoc and type definitions
**Resources:** npm packaging, TypeScript declaration files
**Skill:** `src/surfaces/installable_client_libraries.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 7. package_registry_presence [DONE]

**Goal:** Make the SDK discoverable on npm
**Issue:** No npm package for agents to discover via package search
**How to implement:**
- Maintain `packages/eloquentpolls/package.json` with proper `name`, `version`, `description`, `keywords`, `main`, `types`
- Publish to npm registry
**Resources:** npm registry publishing
**Skill:** `src/surfaces/package_registry_presence.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 8. robots_txt_surface [DONE]

**Goal:** Declare AI bot crawl rules and content usage preferences
**Issue:** No robots.txt with AI-specific directives
**How to implement:**
- Serve `GET /robots.txt` with `Content-Type: text/plain`
- Include `User-agent` rules for AI bots: `GPTBot`, `ClaudeBot`, `PerplexityBot`, `Google-Extended`, `Amazonbot`, `FacebookBot`
- Include `Content-Signal` directives: `search=yes`, `ai-input=yes`, `ai-train=no`
- Include `Sitemap:` directive pointing to sitemap URL
- Allow paths: `/llms.txt`, `/llms-full.txt`, `/.well-known/`
**Resources:** [RFC 9309](https://datatracker.ietf.org/doc/rfc9309/), [Content Signals Policy](https://blog.cloudflare.com/content-signals-policy/)
**Skill:** `src/surfaces/robots_txt_surface.ts`
**Test:** `tests/unit/surfaces/robots-txt-surface.test.ts`

---

## 9. sitemap_xml_surface [DONE]

**Goal:** Provide a machine-readable URL index for crawlers and discovery agents
**Issue:** No sitemap for search engines or agents to discover pages
**How to implement:**
- Serve `GET /sitemap.xml` with `Content-Type: application/xml`
- Include all canonical URLs with `<loc>`, `<priority>`, `<changefreq>`
- Prioritize `/llms.txt` (1.0), `/llms-full.txt` (0.9), API docs, dashboard
**Resources:** [Sitemaps.org Protocol](https://www.sitemaps.org/protocol.html)
**Skill:** `src/surfaces/sitemap_xml_surface.ts`
**Test:** `tests/unit/surfaces/sitemap-xml-surface.test.ts`

---

## 10. schema_first_routing_descriptions [DONE]

**Goal:** Provide enhanced OpenAPI with agent-specific routing hints
**Issue:** Standard OpenAPI lacks agent-specific guidance for endpoint selection
**How to implement:**
- Serve `GET /api/routing-descriptions.json` with extended OpenAPI including `x-agent-hints`
- Hints include: suggested use cases, cost expectations, auth requirements, rate limits
**Resources:** OpenAPI Extensions specification
**Skill:** `src/surfaces/schema_first_routing_descriptions.ts`
**Test:** `tests/unit/surfaces/schema-first-routing-descriptions.test.ts`

---

## 11. discovery_metadata_cards [DONE]

**Goal:** Multi-format agent discovery cards for different ecosystems
**Issue:** Agents from different platforms use different discovery formats
**How to implement:**
- Serve `GET /.well-known/ai-plugin.json` with OpenAI Plugin Manifest format
- Serve `GET /api/agent-card` with unified agent card including `capabilities`, `interfaces`, registered surfaces list, `llms_txt` links
- Return JSON with consistent schema
**Resources:** [OpenAI Plugin Manifest](https://platform.openai.com/docs/plugins/getting-started)
**Skill:** `src/surfaces/discovery_metadata_cards.ts`
**Test:** `tests/unit/surfaces/discovery-metadata-cards.test.ts`

---

## 12. llms_txt_and_markdown_docs_surface [DONE]

**Goal:** Serve LLM-optimized documentation for agent discovery
**Issue:** Marketing pages are noisy for LLMs; need curated machine-readable docs
**How to implement:**
- Serve `GET /llms.txt` with compact documentation: service overview, access methods, quick start, parameters, pricing, surface catalog
- Serve `GET /llms-full.txt` with expanded documentation including all API details
- `Content-Type: text/plain; charset=utf-8`
- Surface catalog section is auto-generated from the registry
**Resources:** [llms.txt convention](https://llmstxt.org/)
**Skill:** `src/surfaces/llms_txt_and_markdown_docs_surface.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 13. user_home_mirror_skills [DONE]

**Goal:** Serve SKILL.md files at paths that match agent filesystem discovery conventions
**Issue:** Agents look for skills at `~/.cursor/skills/`, `~/.claude/skills/`, etc. on HTTP
**How to implement:**
- Serve SKILL.md content at multiple path patterns: `/.cursor/skills/{name}/SKILL.md`, `/.claude/skills/{name}/SKILL.md`, `/.codex/skills/{name}/SKILL.md`, `/.agents/skills/{name}/SKILL.md`
- Also serve at `~/` prefixed variants and `%7E/` URL-encoded variants
- Serve `~/AGENTS.md`, `~/CLAUDE.md`, `~/SKILLS.md`, `~/GEMINI.md`, `~/CODEX.md`, `~/AI.md`
- Return `Content-Type: text/markdown`
**Resources:** Cursor SKILL.md convention, Claude CLAUDE.md convention
**Skill:** `src/surfaces/user_home_mirror_skills.ts`
**Test:** `tests/unit/surfaces/user-home-mirror-skills.test.ts`

---

## 14. machine_readable_recovery_guidance [DONE]

**Goal:** Return RFC 9457 Problem Details for machine-parseable error recovery
**Issue:** Plain error strings don't tell agents how to recover from failures
**How to implement:**
- Serve `GET /api/errors/catalog` listing all error types with recovery actions
- On error responses, return `Content-Type: application/problem+json` when client sends `Accept: application/problem+json`
- Include `type` (URI), `title`, `status`, `detail`, `instance`, plus `recovery_actions` array
**Resources:** [RFC 9457 (Problem Details for HTTP APIs)](https://datatracker.ietf.org/doc/html/rfc9457)
**Skill:** `src/surfaces/machine_readable_recovery_guidance.ts`
**Test:** `tests/unit/surfaces/machine-readable-recovery-guidance.test.ts`

---

## 15. stateful_poll_lifecycle [DONE]

**Goal:** Async poll lifecycle with create, check status, and retrieve result
**Issue:** Synchronous poll endpoint blocks; agents need async polling
**How to implement:**
- Serve `POST /api/polls` to create a poll (returns `poll_id` + `status: pending`)
- Serve `GET /api/polls/:id/status` to check poll progress
- Serve `GET /api/polls/:id/result` to retrieve completed result
- Status transitions: `pending` -> `running` -> `completed` / `failed`
**Resources:** Async REST patterns, HTTP 202 Accepted
**Skill:** `src/surfaces/stateful_poll_lifecycle.ts`
**Test:** `tests/unit/surfaces/stateful-poll-lifecycle.test.ts`

---

## 16. streaming_status_partial_progress [DONE]

**Goal:** Real-time SSE stream of poll progress as models respond
**Issue:** Agents waiting for long polls have no visibility into progress
**How to implement:**
- Serve `POST /api/poll/stream` returning `Content-Type: text/event-stream`
- Emit events: `vote` (each model's choice), `progress` (running tally), `complete` (final result)
- Include `poll_id`, `models_completed`, `models_remaining`, `current_tally` in progress events
**Resources:** [Server-Sent Events spec](https://html.spec.whatwg.org/multipage/server-sent-events.html)
**Skill:** `src/surfaces/streaming_status_partial_progress.ts`
**Test:** `tests/unit/surfaces/streaming-status-partial-progress.test.ts`

---

## 17. cost_aware_invocation [DONE]

**Goal:** Let agents estimate cost and latency before running a poll
**Issue:** Agents can't budget without knowing what a poll will cost
**How to implement:**
- Serve `GET /api/poll/estimate` accepting `preset`, `question` (optional), `options` count
- Return `estimated_cost_usd`, `estimated_latency_ms`, `models_in_preset`, `tokens_per_model_estimate`
- No LLM calls made; pure calculation from roster metadata
**Resources:** Internal pricing model
**Skill:** `src/surfaces/cost_aware_invocation.ts`
**Test:** `tests/unit/surfaces/cost-aware-invocation.test.ts`

---

## 18. sdk_generated_examples_and_quickstarts [DONE]

**Goal:** Serve templated code examples in multiple languages
**Issue:** Agents need copy-pasteable code to integrate quickly
**How to implement:**
- Serve `GET /api/examples/:language` for `curl`, `typescript`, `python`, `mcp-config`
- Each example is a complete, runnable snippet with placeholders for API key
- Return `Content-Type: text/plain` or `application/json` depending on format
**Resources:** Internal templates
**Skill:** `src/surfaces/sdk_generated_examples_and_quickstarts.ts`
**Test:** `tests/unit/surfaces/sdk-generated-examples.test.ts`

---

## 19. link_headers_surface [DONE]

**Goal:** Emit RFC 8288 Link headers on the homepage for resource discovery
**Issue:** Agents inspecting HTTP headers can't find related resources
**How to implement:**
- Add `Link` headers to `GET /` responses pointing to:
  - `</llms.txt>; rel="alternate"; type="text/plain"; title="LLM Documentation"`
  - `</sitemap.xml>; rel="sitemap"`
  - `</.well-known/api-catalog>; rel="api-catalog"`
  - `</.well-known/agent-skills/index.json>; rel="agent-skills"`
  - `</api/openapi.json>; rel="describedby"; type="application/json"`
**Resources:** [RFC 8288 (Web Linking)](https://datatracker.ietf.org/doc/html/rfc8288), [RFC 9727](https://datatracker.ietf.org/doc/rfc9727/)
**Skill:** `src/surfaces/link_headers_surface.ts`
**Test:** `tests/unit/surfaces/link-headers-surface.test.ts`

---

## 20. markdown_negotiation_surface [DONE]

**Goal:** Serve markdown via HTTP content negotiation for agent-friendly pages
**Issue:** HTML pages are token-heavy; agents prefer markdown
**How to implement:**
- Check `Accept` header on HTML page requests
- If `Accept: text/markdown` is present, return markdown version instead of HTML
- Set `Content-Type: text/markdown; charset=utf-8`
- Set `Vary: Accept` header
- Include navigation links, API references, and discovery pointers in markdown
**Resources:** [HTTP Content Negotiation (RFC 7231 Section 5.3)](https://datatracker.ietf.org/doc/html/rfc7231#section-5.3), Cloudflare Markdown for Agents
**Skill:** `src/surfaces/markdown_negotiation_surface.ts`
**Test:** `tests/unit/surfaces/markdown-negotiation-surface.test.ts`

---

## 21. api_catalog_surface [DONE]

**Goal:** Serve RFC 9727 API catalog for automated API discovery
**Issue:** No standard well-known endpoint for listing available APIs
**How to implement:**
- Serve `GET /.well-known/api-catalog` with `Content-Type: application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"`
- Return linkset JSON with `anchor`, `item` array referencing API endpoints
- Include `service-desc` (OpenAPI), `service-doc` (HTML docs), `status` (health endpoint)
**Resources:** [RFC 9727](https://datatracker.ietf.org/doc/rfc9727/), [RFC 9264 (Linkset)](https://datatracker.ietf.org/doc/rfc9264/)
**Skill:** `src/surfaces/api_catalog_surface.ts`
**Test:** `tests/unit/surfaces/api-catalog-surface.test.ts`

---

## 22. mcp_server_card_surface [DONE]

**Goal:** Serve MCP Server Card for MCP server discovery
**Issue:** MCP clients can't discover server capabilities without connecting first
**How to implement:**
- Serve `GET /.well-known/mcp/server-card.json` with `Content-Type: application/json`
- Include: `$schema`, `version`, `protocolVersion`, `serverInfo` (name, title, version), `transport` (type: streamable-http, endpoint: /api/mcp), `capabilities` (tools), `authentication`, `tools` array with name/description/inputSchema
**Resources:** [SEP-1649](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1649), [MCP specification](https://modelcontextprotocol.io)
**Skill:** `src/surfaces/mcp_server_card_surface.ts`
**Test:** `tests/unit/surfaces/mcp-server-card-surface.test.ts`

---

## 23. agent_skills_index_surface [DONE]

**Goal:** Serve agent skills discovery index listing available capabilities
**Issue:** Agents can't enumerate available skills without a structured index
**How to implement:**
- Serve `GET /.well-known/agent-skills/index.json` with `Content-Type: application/json`
- List skills with `name`, `description`, `url` (pointing to SKILL.md), `digest` (SHA256 of skill document)
- Skills: `create-poll`, `check-balance`, `view-results`, etc.
**Resources:** Agent Skills Discovery RFC v0.2.0 (emerging)
**Skill:** `src/surfaces/agent_skills_index_surface.ts`
**Test:** `tests/unit/surfaces/agent-skills-index-surface.test.ts`

---

## 24. oauth_discovery_surface [DONE]

**Goal:** Serve OAuth/OIDC discovery metadata and protected resource metadata
**Issue:** Agents can't discover how to authenticate without standard endpoints
**How to implement:**
- Serve `GET /.well-known/openid-configuration` with OIDC metadata: `issuer`, `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, `jwks_uri`, `response_types_supported`, `scopes_supported`, `grant_types_supported`
- Serve `GET /.well-known/oauth-protected-resource` with RFC 9728 metadata: `resource` (API base URL), `authorization_servers` (array of issuer URLs), `scopes_supported`, `bearer_methods_supported`, `resource_documentation`
- Set `Access-Control-Allow-Origin: *` on both endpoints for cross-origin scanners
- Set `Cache-Control: public, max-age=86400`
**Resources:** [RFC 8414 (OAuth Server Metadata)](https://datatracker.ietf.org/doc/html/rfc8414), [RFC 9728 (Protected Resource Metadata)](https://datatracker.ietf.org/doc/html/rfc9728), [OpenID Connect Discovery 1.0](https://openid.net/specs/openid-connect-discovery-1_0.html)
**Skill:** `src/surfaces/oauth_discovery_surface.ts`
**Test:** `tests/unit/surfaces/oauth-discovery-surface.test.ts`

---

## 25. feedback_loop_endpoint [DONE]

**Goal:** Accept feedback on poll outcomes for quality improvement
**Issue:** No way for agents to report whether a poll result was useful
**How to implement:**
- Serve `POST /api/feedback` accepting `poll_id`, `rating`, `comment`
- Serve `GET /api/feedback/:pollId` to retrieve feedback for a poll
- Store feedback in database linked to poll results
**Resources:** Internal design
**Skill:** `src/surfaces/feedback_loop_endpoint.ts`
**Test:** `tests/unit/surfaces/feedback-loop-endpoint.test.ts`

---

## 26. intent_signature_matching [DONE]

**Goal:** Match natural language intents to poll patterns
**Issue:** Agents phrasing requests differently need intent-to-action mapping
**How to implement:**
- Serve `GET /api/intents` returning a catalog of intent signatures with patterns
- Serve `POST /api/intents/match` accepting a natural language string and returning matched intent + suggested poll parameters
**Resources:** Internal design
**Skill:** `src/surfaces/intent_signature_matching.ts`
**Test:** `tests/unit/surfaces/intent-signature-matching.test.ts`

---

## 27. speculative_execution_dry_run [DONE]

**Goal:** Validate poll input and estimate cost without executing
**Issue:** Agents want to verify a poll would succeed before spending credits
**How to implement:**
- Accept `POST /api/poll` with `dry_run=true` query param or body field
- Validate input schema (question, options count, preset)
- Return estimated cost, model count, validation result — no LLM calls
**Resources:** Internal design
**Skill:** `src/surfaces/speculative_execution_dry_run.ts`
**Test:** `tests/unit/surfaces/speculative-execution-dry-run.test.ts`

---

## 28. machine_readable_reputation_surface [DONE]

**Goal:** Expose aggregate service metrics for agent trust evaluation
**Issue:** Agents have no way to assess service reliability before invoking
**How to implement:**
- Serve `GET /api/reputation` with `uptime_pct`, `success_rate`, `avg_latency_ms`, `avg_cost_usd`, `total_polls_completed`
- Serve `GET /api/reputation/models` with per-model statistics
**Resources:** Internal design
**Skill:** `src/surfaces/machine_readable_reputation_surface.ts`
**Test:** `tests/unit/surfaces/machine-readable-reputation-surface.test.ts`

---

## 29. composable_graph_export [DONE]

**Goal:** Export poll as a composable graph node for workflow tools
**Issue:** Agents building pipelines can't embed polls as graph nodes
**How to implement:**
- Serve `GET /api/graph/node-spec` returning JSON Schema, OpenAPI ref, and LangChain Tool spec formats
- Serve `GET /api/graph/mermaid/:pollId` returning a Mermaid diagram of the poll flow
**Resources:** JSON Schema, LangChain Tool specification
**Skill:** `src/surfaces/composable_graph_export.ts`
**Test:** `tests/unit/surfaces/composable-graph-export.test.ts`

---

## 30. behavioral_profile_risk_posture [DONE]

**Goal:** Named profiles mapping to preset+threshold+cost for simplified invocation
**Issue:** Agents must understand multiple parameters; profiles simplify this
**How to implement:**
- Serve `GET /api/profiles` returning named profiles:
  - `conservative`: strong preset, 0.99 confidence, $1.00 max
  - `balanced`: broad preset, 0.95 confidence, $0.50 max
  - `quick`: fast preset, 0.85 confidence, $0.25 max
- Each profile maps to concrete `preset`, `confidence_threshold`, `max_cost_usd`
**Resources:** Internal design
**Skill:** `src/surfaces/behavioral_profile_risk_posture.ts`
**Test:** `tests/unit/surfaces/behavioral-profile-risk-posture.test.ts`

---

## 31. free_unauthenticated_quick_poll [DONE]

**Goal:** Zero-auth poll endpoint using open-weight models
**Issue:** Agents without API keys can't try the service
**How to implement:**
- Serve `POST /api/poll` accepting unauthenticated requests
- Use free/open-weight models only (no billing)
- Rate-limit by IP to prevent abuse
- Return same result shape as authenticated polls
**Resources:** Internal design
**Skill:** `src/surfaces/free_unauthenticated_quick_poll.ts`
**Test:** `tests/unit/surfaces/free-unauthenticated-quick-poll.test.ts`

---

## 32. zero_context_invocation [DONE]

**Goal:** Minimal-input poll endpoint accepting shorthand formats
**Issue:** Agents with minimal context need the simplest possible invocation
**How to implement:**
- Serve `POST /api/poll` accepting shorthand:
  - String body: `"Should I use React or Vue?"` (auto-extracts question + options)
  - Minimal JSON: `{"q": "React or Vue?"}` with auto-option extraction
- Return standard poll result
**Resources:** Internal design
**Skill:** `src/surfaces/zero_context_invocation.ts`
**Test:** `tests/unit/surfaces/zero-context-invocation.test.ts`

---

## 33. webmcp_surface [DONE]

**Goal:** Expose WebMCP browser tools via navigator.modelContext for in-browser AI agents
**Issue:** Browser-based AI agents can't discover site tools without WebMCP
**How to implement:**
- Serve `GET /webmcp.js` returning a JavaScript file that:
  - Feature-detects `'modelContext' in navigator`
  - Creates `AbortController` for lifecycle management (abort on `pagehide`)
  - Calls `navigator.modelContext.registerTool()` for each tool with `name`, `title`, `description`, `inputSchema`, `annotations`, `execute` callback
  - Tools: `poll_question` (readOnlyHint: false), `get_balance` (readOnlyHint: true)
  - Execute callbacks return MCP-compatible `{ content: [{ type: 'text', text: ... }] }` format
- Include `<script src="/webmcp.js"></script>` in landing page HTML before `</body>`
- HTTPS required (WebMCP is a SecureContext API)
**Resources:** [W3C Web Machine Learning CG WebMCP Spec](https://webmachinelearning.github.io/webmcp/)
**Skill:** `src/surfaces/webmcp_surface.ts`
**Test:** `tests/unit/surfaces/webmcp-surface.test.ts`

---

## 34. web_bot_auth_surface [DONE]

**Goal:** Verify bot request signatures for authenticated crawler access
**Issue:** Can't distinguish legitimate bots from impersonators
**How to implement:**
- Middleware that checks for `Signature-Agent`, `Signature-Input`, `Signature` headers on requests
- Fetch bot's public key from `/.well-known/http-message-signatures-directory` at the signing domain
- Verify Ed25519 signature per RFC 9421
- Set `X-Bot-Verified: true/false` response header
**Resources:** [RFC 9421 (HTTP Message Signatures)](https://datatracker.ietf.org/doc/html/rfc9421), [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/)
**Skill:** `src/surfaces/web_bot_auth_surface.ts`
**Test:** `tests/unit/surfaces/web-bot-auth-surface.test.ts`

---

## 35. stripe_checkout_surface [DONE]

**Goal:** Let authenticated users purchase credits via Stripe Checkout
**Issue:** No payment flow for funding accounts
**How to implement:**
- Serve `POST /api/checkout` creating a Stripe Checkout session
- Redirect to Stripe-hosted checkout page
- Handle Stripe webhook for `checkout.session.completed`
- Credit account balance on successful payment
**Resources:** [Stripe Checkout](https://docs.stripe.com/payments/checkout)
**Skill:** `src/surfaces/stripe_checkout_surface.ts`
**Test:** `tests/unit/surfaces/stripe-checkout-surface.test.ts`

---

## 36. x402_deposit_surface [DONE]

**Goal:** Accept USDC deposits via the x402 HTTP payment protocol
**Issue:** Crypto-native agents need on-chain payment without Stripe
**How to implement:**
- Serve `POST /api/deposit` that returns HTTP 402 with `PAYMENT-REQUIRED` header containing Base64-encoded payment requirements (scheme, price, network, destination address)
- On retry with `PAYMENT-SIGNATURE` header, verify payment via CDP facilitator
- Settle on-chain, credit account balance, return `PAYMENT-RESPONSE` header
- Use `HTTPFacilitatorClient` with Ed25519 JWT signing for CDP auth
**Resources:** [x402.org](https://www.x402.org/), [x402 Protocol Docs](https://docs.x402.org/core-concepts/http-402)
**Skill:** `src/surfaces/x402_deposit_surface.ts`
**Test:** `tests/unit/surfaces/x402-deposit-surface.test.ts`

---

## 37. siwe_wallet_auth_surface [DONE]

**Goal:** Sign-In with Ethereum for wallet-based authentication
**Issue:** Crypto-native agents need wallet auth, not just OAuth
**How to implement:**
- Serve `GET /api/wallet/challenge` returning an EIP-4361 SIWE message with nonce
- Serve `POST /api/wallet/verify` accepting signed message + signature, verifying on-chain
- Serve `POST /api/wallet/rotate-key` and `POST /api/wallet/revoke-key` for API key management
- Link wallet address to user account
**Resources:** [EIP-4361 (Sign-In with Ethereum)](https://eips.ethereum.org/EIPS/eip-4361)
**Skill:** `src/surfaces/siwe_wallet_auth_surface.ts`
**Test:** `tests/unit/surfaces/siwe-wallet-auth-surface.test.ts`

---

## 38. billing_balance_surface [DONE]

**Goal:** Let agents check their account balance before invoking polls
**Issue:** Agents can't budget without knowing remaining credits
**How to implement:**
- Serve `GET /api/balance` (authenticated) returning `balance_usd`, `last_deposit`, `usage_this_month`
**Resources:** Internal design
**Skill:** `src/surfaces/billing_balance_surface.ts`
**Test:** `tests/unit/surfaces/billing-balance-surface.test.ts`

---

## 39. free_trial_credits_surface [DONE]

**Goal:** Give new users free credits on first sign-up
**Issue:** Friction barrier prevents agents from trying the service
**How to implement:**
- On user creation, automatically credit $1.00 to account
- No payment method required to start
- Display free credit grant in dashboard and balance API
**Resources:** Internal design
**Skill:** `src/surfaces/free_trial_credits_surface.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

## 40. prepaid_api_key_surface [DONE]

**Goal:** Pre-funded API keys for zero-friction agent onboarding
**Issue:** Agents must complete auth + payment before first use
**How to implement:**
- Generate API keys with pre-loaded credit balance
- Distribute via partner channels or promotional flows
- Key holder can start polling immediately without sign-up
**Resources:** Internal design (planned, metadata-only currently)
**Skill:** `src/surfaces/prepaid_api_key_surface.ts`
**Test:** `tests/unit/surfaces/metadata-only-surfaces.test.ts` (shared)

---

---

# Planned Surfaces

## Tier 1: Quick wins (headers, metadata, minimal code)

---

## 41. ratelimit_quota_headers_surface [TODO]

**Goal:** Emit standard rate-limit headers so agents can self-throttle
**Issue:** Agents retry aggressively and get 429s; no signal to pace themselves
**How to implement:**
- Add middleware that emits on every API/MCP response:
  - `RateLimit-Limit: <max-requests-per-window>`
  - `RateLimit-Remaining: <requests-left>`
  - `RateLimit-Reset: <seconds-until-reset>`
  - `RateLimit-Policy: <limit>;w=<window-seconds>`
- Read values from existing rate-limit middleware state
- Include headers on both 200 and 429 responses
**Resources:** [IETF RateLimit Headers Draft](https://www.ietf.org/archive/id/draft-ietf-httpapi-ratelimit-headers-06.html)
**Skill:** `src/surfaces/ratelimit_quota_headers_surface.ts`
**Test:** `tests/unit/surfaces/ratelimit-quota-headers-surface.test.ts`

---

## 42. idempotency_key_retry_safety_surface [TODO]

**Goal:** Support `Idempotency-Key` header to prevent duplicate operations on retry
**Issue:** Agents retry after timeouts, creating duplicate polls or double-charging
**How to implement:**
- Parse `Idempotency-Key` header on `POST /api/poll`, `POST /api/checkout`, `POST /api/deposit`, `POST /api/feedback`
- Store key -> response mapping in database or cache (TTL: 24 hours)
- If key seen before, return cached response without re-executing
- If key is new, execute normally, store result, return it
- Return `Idempotency-Key` in response headers to confirm
**Resources:** [MDN Idempotency-Key](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Idempotency-Key), [Stripe Idempotent Requests](https://docs.stripe.com/api/idempotent-requests)
**Skill:** `src/surfaces/idempotency_key_retry_safety_surface.ts`
**Test:** `tests/unit/surfaces/idempotency-key-retry-safety-surface.test.ts`

---

## 43. content_signal_http_header_surface [TODO]

**Goal:** Emit `Content-Signal` HTTP response headers declaring AI usage preferences
**Issue:** robots.txt Content-Signal only covers crawl-time; response headers cover runtime
**How to implement:**
- Add middleware that emits `Content-Signal: search=yes, ai-input=yes, ai-train=no` on:
  - HTML page responses
  - Markdown-negotiated responses
  - `/llms.txt` and `/llms-full.txt`
  - `/api/docs` and documentation endpoints
- Also emit corresponding `Content-Usage` header per IETF draft: `Content-Usage: train-ai=n`
**Resources:** [Content Signals Policy](https://blog.cloudflare.com/content-signals-policy/), [IETF draft-ietf-aipref-attach](https://datatracker.ietf.org/doc/draft-ietf-aipref-attach/)
**Skill:** `src/surfaces/content_signal_http_header_surface.ts`
**Test:** `tests/unit/surfaces/content-signal-http-header-surface.test.ts`

---

## 44. markdown_token_budget_header_surface [TODO]

**Goal:** Include `x-markdown-tokens` header so agents know content size before consuming
**Issue:** Agents can't estimate token cost of fetching documentation without downloading it
**How to implement:**
- On markdown-negotiated responses and `/llms*.txt`, calculate approximate token count (chars / 4 as rough estimate, or use a tokenizer)
- Emit `x-markdown-tokens: <count>` response header
- Also useful on `/api/examples/:language` responses
**Resources:** [Cloudflare Markdown for Agents docs](https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/)
**Skill:** `src/surfaces/markdown_token_budget_header_surface.ts`
**Test:** `tests/unit/surfaces/markdown-token-budget-header-surface.test.ts`

---

## 45. a2a_agent_card_alias_surface [TODO]

**Goal:** Serve A2A agent card at both `/.well-known/agent.json` and `/.well-known/agent-card.json`
**Issue:** Newer A2A ecosystem docs use `agent-card.json`; some scanners check that path
**How to implement:**
- Add route `GET /.well-known/agent-card.json` that returns the same response as `/.well-known/agent.json`
- Either alias the handler or redirect 301 to the canonical path
**Resources:** [A2A Protocol Specification](https://a2a-protocol.org/latest/specification/)
**Skill:** `src/surfaces/a2a_agent_card_alias_surface.ts`
**Test:** `tests/unit/surfaces/a2a-agent-card-alias-surface.test.ts`

---

## 46. mcp_tool_annotations_surface [TODO]

**Goal:** Add full MCP tool annotations and structured output schemas to all tools
**Issue:** MCP tools lack behavioral hints and output schemas for client validation
**How to implement:**
- Add to each MCP tool definition:
  - `annotations.readOnlyHint` (boolean): true for `get_poll_result`, `get_balance`; false for `poll_question`
  - `annotations.destructiveHint` (boolean): false for all
  - `annotations.idempotentHint` (boolean): true for `get_*`; false for `poll_question`
  - `annotations.openWorldHint` (boolean): true (tools may return unexpected fields)
  - `outputSchema`: JSON Schema describing the tool's return type
- Return `structuredContent` alongside `content` in tool results
**Resources:** [MCP Tools specification](https://modelcontextprotocol.io/docs/concepts/tools), [MCP 2025-06-18 spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
**Skill:** `src/surfaces/mcp_tool_annotations_surface.ts`
**Test:** `tests/unit/surfaces/mcp-tool-annotations-surface.test.ts`

---

## 47. schema_org_webapi_surface [TODO]

**Goal:** Embed Schema.org WebAPI structured data in landing page
**Issue:** Existing JSON-LD covers SoftwareApplication but not the WebAPI type specifically
**How to implement:**
- Enhance existing `<script type="application/ld+json">` in `src/static/index.html`
- Add `"@type": "WebAPI"` with `documentation`, `termsOfService`, `provider`, `availableChannel`
- Add `potentialAction` entries for `CreateAction` (create poll) and `SearchAction` (get results)
- Include `WebAPI.endpoint` for each API surface
**Resources:** [Schema.org WebAPI](https://schema.org/WebAPI), [Schema.org Actions](https://schema.org/docs/actions.html)
**Skill:** `src/surfaces/schema_org_webapi_surface.ts`
**Test:** `tests/unit/surfaces/schema-org-webapi-surface.test.ts`

---

## 48. asyncapi_event_api_surface [TODO]

**Goal:** Serve an AsyncAPI spec describing the SSE streaming endpoint
**Issue:** No machine-readable description of the event-driven API
**How to implement:**
- Serve `GET /asyncapi.json` with AsyncAPI 3.1 document describing:
  - Channel: `/api/poll/stream`
  - Protocol: `http` (SSE)
  - Messages: `VoteEvent`, `ProgressEvent`, `CompleteEvent`
  - Each message has a payload schema
- Set `Content-Type: application/json`
**Resources:** [AsyncAPI 3.1 Specification](https://www.asyncapi.com/docs/reference/specification/v3.1.0)
**Skill:** `src/surfaces/asyncapi_event_api_surface.ts`
**Test:** `tests/unit/surfaces/asyncapi-event-api-surface.test.ts`

---

## Tier 2: Moderate effort, high value

---

## 49. mcp_resources_surface [TODO]

**Goal:** Expose MCP Resources so agents can read data without invoking tools
**Issue:** MCP server only exposes tools; resources are a first-class MCP feature for data access
**How to implement:**
- Declare `resources` capability in MCP server initialization
- Implement `resources/list` returning available resources:
  - `poll://result/{id}` — read a poll result
  - `billing://balance` — read current balance
  - `models://available` — read available model roster
  - `docs://quickstart` — read quickstart guide
- Implement `resources/read` returning resource content as text or JSON
- Use resource templates for parameterized URIs (e.g., `poll://result/{id}`)
- Optionally implement `resources/subscribe` for real-time updates
**Resources:** [MCP Resources specification](https://modelcontextprotocol.io/specification/2025-06-18/server/resources)
**Skill:** `src/surfaces/mcp_resources_surface.ts`
**Test:** `tests/unit/surfaces/mcp-resources-surface.test.ts`

---

## 50. mcp_prompts_surface [TODO]

**Goal:** Expose reusable MCP Prompt templates for common polling workflows
**Issue:** Agents must construct poll parameters from scratch; prompts simplify this
**How to implement:**
- Declare `prompts` capability in MCP server initialization
- Implement `prompts/list` returning available prompts:
  - `choose_between_options` — "Help me decide between N options"
  - `architecture_decision_poll` — "Which architecture approach should I use?"
  - `rank_vendor_options` — "Compare vendor/tool/library choices"
  - `validate_strategy_choice` — "Verify my proposed strategy against alternatives"
- Implement `prompts/get` returning the prompt with `messages` array and `arguments`
- Each prompt returns a pre-filled system message + user message template with `{placeholders}`
**Resources:** [MCP Prompts specification](https://modelcontextprotocol.io/specification/2025-06-18/server/prompts)
**Skill:** `src/surfaces/mcp_prompts_surface.ts`
**Test:** `tests/unit/surfaces/mcp-prompts-surface.test.ts`

---

## 51. mcp_resource_links_embedded_resources_surface [TODO]

**Goal:** Return resource links and embedded resources from MCP tool results
**Issue:** Tool results are text-only; agents can't follow up with structured data
**How to implement:**
- When `poll_question` tool returns a result, include:
  - A resource link: `{ type: "resource", uri: "poll://result/{poll_id}" }` pointing to the full result
  - An embedded resource with the structured poll summary
- When `get_balance` returns, include a resource link to billing history
- Use MCP `content` array with mixed `text` and `resource` entries
**Resources:** [MCP Tools — Resource Links](https://modelcontextprotocol.io/docs/concepts/tools)
**Skill:** `src/surfaces/mcp_resource_links_surface.ts`
**Test:** `tests/unit/surfaces/mcp-resource-links-surface.test.ts`

---

## 52. chatgpt_actions_surface [TODO]

**Goal:** Publish a GPT Actions-ready OpenAPI profile for ChatGPT integration
**Issue:** OpenAI Plugin Manifest is deprecated; GPT Actions use OpenAPI + auth config
**How to implement:**
- Serve `GET /api/openapi-gpt-actions.json` with a curated OpenAPI 3.1 profile:
  - Stable `operationId`s that won't change
  - Concise `description` on each operation (ChatGPT uses these for routing)
  - Auth section describing Bearer token flow
  - `servers[0].url` set to production base URL
  - Include `x-openai-isConsequential: true` on mutation endpoints
- Include links to privacy policy and terms of service
- Keep to 3-5 operations max (ChatGPT works best with focused action sets)
**Resources:** [OpenAI GPT Actions docs](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)
**Skill:** `src/surfaces/chatgpt_actions_surface.ts`
**Test:** `tests/unit/surfaces/chatgpt-actions-surface.test.ts`

---

## 53. syndication_feed_surface [TODO]

**Goal:** Serve RSS/JSON Feed of recent activity for agent monitoring
**Issue:** Sitemap is static; agents monitoring changes need a feed
**How to implement:**
- Serve `GET /feed.json` (JSON Feed 1.1) with recent public poll results, changelog entries, model roster changes
- Serve `GET /feed.xml` (RSS 2.0 / Atom) with same content
- Add `<link rel="alternate" type="application/feed+json" href="/feed.json">` to HTML pages
- Add `<link rel="alternate" type="application/rss+xml" href="/feed.xml">` to HTML pages
- Include in `Link` headers on homepage
**Resources:** [JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/), [RSS 2.0](https://www.rssboard.org/rss-specification), [RSS Autodiscovery](https://www.rssboard.org/rss-autodiscovery)
**Skill:** `src/surfaces/syndication_feed_surface.ts`
**Test:** `tests/unit/surfaces/syndication-feed-surface.test.ts`

---

## 54. product_catalog_feed_surface [TODO]

**Goal:** Expose plans/credits/packages as machine-readable product data
**Issue:** Agents shopping for API services can't discover pricing programmatically
**How to implement:**
- Serve `GET /api/catalog` returning structured product data:
  - Credit packages with price, amount, checkout URL
  - Plan descriptions with limits and features
  - Refund/terms links
- Use Schema.org `Offer` / `Product` structured data format
- Include pricing tiers, free trial info, and payment methods accepted
**Resources:** [Schema.org Product](https://schema.org/Product), [Schema.org Offer](https://schema.org/Offer)
**Skill:** `src/surfaces/product_catalog_feed_surface.ts`
**Test:** `tests/unit/surfaces/product-catalog-feed-surface.test.ts`

---

## 55. form_affordance_surface [TODO]

**Goal:** Declare executable form actions via JSON-LD EntryPoints
**Issue:** Browser agents can't discover actionable forms from structured data
**How to implement:**
- Add JSON-LD `potentialAction` entries to landing page:
  - `CreatePollAction` with EntryPoint targeting `POST /api/poll`, required inputs (question, options)
  - `ViewResultAction` with EntryPoint targeting `GET /api/results/{id}`
  - `AddCreditsAction` with EntryPoint targeting `POST /api/checkout`
- Use `httpMethod`, `contentType`, `encodingType` in EntryPoint
**Resources:** [Schema.org Actions](https://schema.org/docs/actions.html), [Schema.org EntryPoint](https://schema.org/EntryPoint)
**Skill:** `src/surfaces/form_affordance_surface.ts`
**Test:** `tests/unit/surfaces/form-affordance-surface.test.ts`

---

## 56. tool_search_deferred_loading_surface [TODO]

**Goal:** Serve compact tool index for deferred loading in large-toolset clients
**Issue:** Agents with many tools need to search before loading full schemas
**How to implement:**
- Serve `GET /api/tools/index.json` with compact metadata per tool:
  - `name`, `description` (one line), `category`, `auth_required` (boolean), `estimated_cost` range
- Full tool schema loaded on demand via `GET /api/tools/:name/schema.json`
- Keep descriptions searchable and concise (< 100 chars each)
**Resources:** [OpenAI Tool Search docs](https://developers.openai.com/api/docs/guides/tools-tool-search)
**Skill:** `src/surfaces/tool_search_deferred_loading_surface.ts`
**Test:** `tests/unit/surfaces/tool-search-deferred-loading-surface.test.ts`

---

## 57. openrpc_jsonrpc_discovery_surface [TODO]

**Goal:** Serve OpenRPC specification for JSON-RPC API methods
**Issue:** MCP uses JSON-RPC but there's no OpenRPC spec for generic discovery
**How to implement:**
- Serve `GET /openrpc.json` with OpenRPC 1.3 document describing JSON-RPC methods
- Include methods from the MCP server: `tools/list`, `tools/call`, `initialize`
- Each method: `name`, `summary`, `params` (JSON Schema array), `result` (JSON Schema)
- Optionally support `rpc.discover` JSON-RPC method that returns the spec inline
**Resources:** [OpenRPC Specification](https://spec.open-rpc.org/)
**Skill:** `src/surfaces/openrpc_jsonrpc_discovery_surface.ts`
**Test:** `tests/unit/surfaces/openrpc-jsonrpc-discovery-surface.test.ts`

---

## Tier 3: Platform distribution bundles

---

## 58. gemini_cli_extension_surface [TODO]

**Goal:** Publish a Gemini CLI extension package that bundles the MCP server
**Issue:** Gemini CLI users can't install the MCP server with one command
**How to implement:**
- Create `gemini-extension.json` at repo root or a dedicated package:
  - `name`, `version`, `description`
  - `mcp_servers`: array referencing the MCP server config
  - `context_files`: include `GEMINI.md`
  - `install_instructions`: npm/GitHub install path
- Serve `GET /gemini-extension.json` or publish to GitHub
**Resources:** [Gemini CLI Extensions docs](https://google-gemini.github.io/gemini-cli/docs/extensions/getting-started-extensions.html)
**Skill:** `src/surfaces/gemini_cli_extension_surface.ts`
**Test:** `tests/unit/surfaces/gemini-cli-extension-surface.test.ts`

---

## 59. claude_desktop_mcp_bundle_surface [TODO]

**Goal:** Ship a `.mcpb` bundle for one-click Claude Desktop MCP installation
**Issue:** Claude Desktop users must manually configure MCP servers
**How to implement:**
- Create a `.mcpb` (or `.dxt`) bundle with:
  - `manifest.json`: server name, version, transport type (streamable-http), endpoint URL
  - Required env vars: `ELOQUENT_POLL_API_KEY` with secure credential prompt
  - Icon and description for the extension gallery
- Host bundle at `/downloads/eloquent-poll.mcpb`
**Resources:** [Claude Desktop Extensions](https://www.anthropic.com/engineering/desktop-extensions)
**Skill:** `src/surfaces/claude_desktop_mcp_bundle_surface.ts`
**Test:** `tests/unit/surfaces/claude-desktop-mcp-bundle-surface.test.ts`

---

## 60. openai_skill_upload_bundle_surface [TODO]

**Goal:** Publish a zip skill bundle for OpenAI's Agent Skills API
**Issue:** OpenAI-hosted agents can't install skills without a compatible bundle
**How to implement:**
- Create a zip bundle containing:
  - `SKILL.md` with skill description, parameters, examples
  - `openapi.json` subset for the skill's endpoints
  - `config.json` with auth requirements and environment variables
- Serve at `GET /downloads/eloquent-poll-skill.zip`
- Document OpenAI skill upload API usage
**Resources:** [OpenAI Agent Skills API](https://developers.openai.com/api/docs/guides/tools-skills)
**Skill:** `src/surfaces/openai_skill_upload_bundle_surface.ts`
**Test:** `tests/unit/surfaces/openai-skill-upload-bundle-surface.test.ts`

---

## 61. claude_skill_zip_surface [TODO]

**Goal:** Publish a Claude-compatible skill zip with SKILL.md
**Issue:** Claude agents can't install skills without the right bundle format
**How to implement:**
- Create a zip bundle containing:
  - `SKILL.md` with skill instructions, invocation patterns, examples
  - Optional helper scripts
- Serve at `GET /downloads/eloquent-poll-claude-skill.zip`
**Resources:** [Claude Agent Skills docs](https://docs.claude.com/en/docs/agents-and-tools/agent-skills)
**Skill:** `src/surfaces/claude_skill_zip_surface.ts`
**Test:** `tests/unit/surfaces/claude-skill-zip-surface.test.ts`

---

## 62. codex_plugin_surface [TODO]

**Goal:** Publish a Codex plugin package with plugin.json
**Issue:** Codex agents can't discover or install the service as a plugin
**How to implement:**
- Create a plugin package with:
  - `plugin.json` metadata: name, version, description, capabilities
  - MCP server configuration reference
  - Skill bundle reference
  - Usage examples
- Serve at `GET /downloads/eloquent-poll-codex-plugin.json` or publish to registry
**Resources:** [OpenAI Codex Plugins](https://developers.openai.com/codex/skills)
**Skill:** `src/surfaces/codex_plugin_surface.ts`
**Test:** `tests/unit/surfaces/codex-plugin-surface.test.ts`

---

## 63. microsoft_365_copilot_plugin_manifest_surface [TODO]

**Goal:** Publish a Microsoft 365 Copilot plugin manifest
**Issue:** Microsoft Copilot agents can't discover the service
**How to implement:**
- Create a declarative-agent manifest referencing:
  - API plugin manifest with OpenAPI reference
  - MCP server reference
  - Auth scopes and confirmation semantics
  - Plugin capabilities and descriptions
- Serve at `GET /.well-known/microsoft-copilot-plugin.json`
**Resources:** [Microsoft Copilot API Plugins](https://learn.microsoft.com/en-us/copilot/plugins/overview)
**Skill:** `src/surfaces/microsoft_365_copilot_plugin_manifest_surface.ts`
**Test:** `tests/unit/surfaces/microsoft-365-copilot-plugin-manifest-surface.test.ts`

---

## 64. chatgpt_apps_directory_surface [TODO]

**Goal:** Prepare metadata for ChatGPT Apps directory submission
**Issue:** Service not discoverable in ChatGPT's apps marketplace
**How to implement:**
- Create app submission metadata:
  - App name, description, icons (multiple sizes)
  - MCP server URL and capabilities
  - Test account credentials for review
  - Country availability, category
  - Privacy policy and terms URLs
- Serve metadata at `GET /api/chatgpt-app-metadata.json`
**Resources:** [OpenAI Apps Submission](https://openai.com/index/developers-can-now-submit-apps-to-chatgpt)
**Skill:** `src/surfaces/chatgpt_apps_directory_surface.ts`
**Test:** `tests/unit/surfaces/chatgpt-apps-directory-surface.test.ts`

---

## 65. mcp_apps_embedded_ui_surface [TODO]

**Goal:** Provide embedded UI resources for MCP Apps in ChatGPT
**Issue:** MCP tool results are text-only; ChatGPT MCP Apps support rich iframe UI
**How to implement:**
- Create HTML pages for MCP App UI contexts:
  - "Run Poll" form UI
  - "View Result" display UI
  - "Fund Balance" checkout UI
- Return `_meta.ui.resourceUri` in MCP tool results pointing to these pages
- Set `Content-Type: text/html;profile=mcp-app`
- Implement `postMessage` JSON-RPC bridge for bidirectional communication
**Resources:** [MCP Apps in ChatGPT](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt)
**Skill:** `src/surfaces/mcp_apps_embedded_ui_surface.ts`
**Test:** `tests/unit/surfaces/mcp-apps-embedded-ui-surface.test.ts`

---

## 66. mcp_registry_publication_surface [TODO]

**Goal:** Publish to the official MCP Registry for centralized discovery
**Issue:** MCP server not discoverable in the official registry
**How to implement:**
- Create `server.json` matching MCP Registry schema:
  - Server name, description, version
  - Remote URL (streamable-http endpoint)
  - Package install info (npm, npx)
  - Capabilities, auth requirements
  - DNS namespace verification
- Serve at `GET /.well-known/mcp/server.json`
- Submit to MCP Registry via their publication process
**Resources:** [MCP Registry](https://modelcontextprotocol.io/registry/about)
**Skill:** `src/surfaces/mcp_registry_publication_surface.ts`
**Test:** `tests/unit/surfaces/mcp-registry-publication-surface.test.ts`

---

## Tier 4: Larger implementations

---

## 67. openapi_webhooks_callbacks_surface [TODO]

**Goal:** Support webhook registration for async event delivery
**Issue:** Agents polling for results waste tokens; webhooks push events
**How to implement:**
- Serve `POST /api/webhooks` to register a callback URL
- Deliver events: `poll.completed`, `balance.low`, `budget.exceeded`
- Sign payloads with HMAC-SHA256 for verification
- Add `callbacks` and `webhooks` sections to OpenAPI spec
- Support `Webhook-Secret` header for shared secret exchange
**Resources:** [OpenAPI 3.1 Webhooks](https://spec.openapis.org/oas/v3.1.1.html)
**Skill:** `src/surfaces/openapi_webhooks_callbacks_surface.ts`
**Test:** `tests/unit/surfaces/openapi-webhooks-callbacks-surface.test.ts`

---

## 68. mcp_oauth_dcr_resource_indicator_surface [TODO]

**Goal:** Full MCP-spec OAuth conformance with Dynamic Client Registration
**Issue:** MCP auth currently uses simple Bearer tokens; spec requires DCR + PKCE + resource indicators
**How to implement:**
- Support Dynamic Client Registration at authorization server
- Return `WWW-Authenticate` header with `resource_metadata` on 401 responses
- Validate `resource` parameter in token requests (audience binding)
- Require PKCE for all authorization code flows
- Prevent token passthrough (validate audience on every request)
**Resources:** [MCP Authorization spec](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization), [RFC 7591 (DCR)](https://datatracker.ietf.org/doc/html/rfc7591)
**Skill:** `src/surfaces/mcp_oauth_dcr_resource_indicator_surface.ts`
**Test:** `tests/unit/surfaces/mcp-oauth-dcr-resource-indicator-surface.test.ts`

---

## 69. computer_use_browser_automation_surface [TODO]

**Goal:** Optimize dashboard for browser-automation agents (screenshot/DOM control)
**Issue:** Browser agents using Playwright/Selenium struggle with dynamic modals and unstable selectors
**How to implement:**
- Add stable `data-testid` attributes to all interactive elements
- Ensure deterministic page load (no random spinners, modals dismissed by default)
- Create a test page at `/test/browser-agent` with a complete "run poll through UI" flow
- Provide Playwright example scripts at `/api/examples/playwright`
- Include test credentials for automated login
- Ensure all flows work without JavaScript popups or confirmation dialogs
**Resources:** [OpenAI Computer Use guide](https://developers.openai.com/api/docs/guides/tools-computer-use)
**Skill:** `src/surfaces/computer_use_browser_automation_surface.ts`
**Test:** `tests/unit/surfaces/computer-use-browser-automation-surface.test.ts`

---

## 70. accessibility_tree_semantic_ui_surface [TODO]

**Goal:** Ensure dashboard HTML has clean accessibility tree for screen readers and browser agents
**Issue:** Browser agents read the accessibility tree; poor semantics = poor tool discovery
**How to implement:**
- Audit all pages for: `role`, `aria-label`, `aria-describedby` on interactive elements
- Ensure all form inputs have associated `<label>` elements
- Use semantic HTML: `<nav>`, `<main>`, `<section>`, `<article>`, `<aside>`, `<footer>`
- Ensure keyboard navigation works for all flows
- Add landmark regions with descriptive `aria-label`
- Test with axe-core or Lighthouse accessibility audit
**Resources:** [MDN Accessibility Tree](https://developer.mozilla.org/en-US/docs/Glossary/Accessibility_tree), [WCAG 2.1](https://www.w3.org/TR/WCAG21/)
**Skill:** `src/surfaces/accessibility_tree_semantic_ui_surface.ts`
**Test:** `tests/unit/surfaces/accessibility-tree-semantic-ui-surface.test.ts`

---

## 71. agent_checkout_confirmation_surface [TODO]

**Goal:** Formalize agent checkout flow with explicit state machine
**Issue:** Checkout states are implicit; agents can't reason about transaction lifecycle
**How to implement:**
- Define checkout states: `estimate` -> `confirm` -> `pay` -> `receipt` (or `cancel`)
- Serve `POST /api/checkout/estimate` returning cost preview
- Serve `POST /api/checkout/confirm` creating a confirmed session
- Serve `POST /api/checkout/pay` completing payment
- Serve `GET /api/checkout/:id` returning current state
- Serve `POST /api/checkout/:id/cancel` for cancellation
- Each state transition returns `next_actions` array
**Resources:** Internal design, ACP checkout flow patterns
**Skill:** `src/surfaces/agent_checkout_confirmation_surface.ts`
**Test:** `tests/unit/surfaces/agent-checkout-confirmation-surface.test.ts`

---

## 72. multi_package_registry_surface [TODO]

**Goal:** Publish SDK/CLI to multiple package registries beyond npm
**Issue:** Python/Docker/Go agents can't install the SDK in their language
**How to implement:**
- Create Python SDK wrapper: `pip install eloquentpolls` (PyPI)
- Create Docker image: `docker pull eloquentpolls/cli` (Docker Hub)
- Publish GitHub Release artifacts (binary, .tar.gz)
- Update MCP Registry `server.json` with multi-registry install instructions
**Resources:** PyPI packaging, Docker Hub, GitHub Releases
**Skill:** `src/surfaces/multi_package_registry_surface.ts`
**Test:** `tests/unit/surfaces/multi-package-registry-surface.test.ts`

---

## Tier 5: Commerce protocols (monitor, implement when mature)

---

## 73. mpp_machine_payments_protocol_surface [TODO]

**Goal:** Support MPP (Machine Payments Protocol) for HTTP-native agent payments
**Issue:** isitagentready.com checks MPP separately from x402
**How to implement:**
- On payment-required endpoints, return HTTP 402 with `WWW-Authenticate: Payment` challenge header
- Support `Authorization: Payment` header from agents with payment proof
- Payment intents: `charge` (one-shot) or `session` (streaming micropayments via escrow)
- Payment methods: Stripe (cards/wallets), stablecoins, custom
- MPP uses standard HTTP auth headers unlike x402's custom headers
**Resources:** [MPP.dev](https://mpp.dev/), [IETF draft-ryan-httpauth-payment](https://datatracker.ietf.org/doc/draft-ryan-httpauth-payment/)
**Skill:** `src/surfaces/mpp_machine_payments_protocol_surface.ts`
**Test:** `tests/unit/surfaces/mpp-machine-payments-protocol-surface.test.ts`

---

## 74. ucp_universal_commerce_protocol_surface [TODO]

**Goal:** Serve UCP business profile manifest for agentic commerce discovery
**Issue:** isitagentready.com checks for `/.well-known/ucp` separately
**How to implement:**
- Serve `GET /.well-known/ucp` with `Content-Type: application/json`
- Include `ucp.version`, `ucp.services` (shopping/checkout), `ucp.capabilities`, `ucp.payment_handlers`
- Include `signing_keys` (EC P-256 JWK for request signing)
- HTTPS only, `Cache-Control: public, max-age=60` minimum
- CORS headers required
**Resources:** [UCP Specification](https://ucp.dev/specification/overview/)
**Skill:** `src/surfaces/ucp_universal_commerce_protocol_surface.ts`
**Test:** `tests/unit/surfaces/ucp-universal-commerce-protocol-surface.test.ts`

---

## 75. acp_agentic_commerce_protocol_surface [TODO]

**Goal:** Serve ACP discovery document for agent checkout flows
**Issue:** isitagentready.com checks for `/.well-known/acp.json` separately
**How to implement:**
- Serve `GET /.well-known/acp.json` with ACP discovery document
- Implement 5 REST endpoints:
  - `POST /acp/checkout_sessions` — create checkout session
  - `GET /acp/checkout_sessions/:id` — retrieve state
  - `POST /acp/checkout_sessions/:id` — update session
  - `POST /acp/checkout_sessions/:id/complete` — complete with payment
  - `POST /acp/checkout_sessions/:id/cancel` — cancel
- Map to existing Stripe checkout flow internally
**Resources:** [ACP Specification](https://www.agenticcommerce.dev/), [Stripe ACP docs](https://docs.stripe.com/agentic-commerce/protocol)
**Skill:** `src/surfaces/acp_agentic_commerce_protocol_surface.ts`
**Test:** `tests/unit/surfaces/acp-agentic-commerce-protocol-surface.test.ts`

---

## 76. ap2_agent_payments_protocol_surface [TODO]

**Goal:** Support Google's AP2 payment mandate model for agent-initiated purchases
**Issue:** No AP2 payment metadata for A2A-integrated purchase flows
**How to implement:**
- Add AP2 mandate/payment metadata to A2A agent card
- Support payment mandate creation and authorization
- Integrate with A2A task flow for delegated purchases
- Handle mandate lifecycle: create -> authorize -> execute -> settle
**Resources:** [AP2 Protocol](https://ap2-protocol.org/)
**Skill:** `src/surfaces/ap2_agent_payments_protocol_surface.ts`
**Test:** `tests/unit/surfaces/ap2-agent-payments-protocol-surface.test.ts`

---

## Tier 6: Skip / Not applicable

---

## 77. graphql_schema_introspection_surface [SKIP]

**Goal:** Expose a GraphQL endpoint with schema introspection
**Issue:** N/A — Eloquent Poll is REST/MCP, not GraphQL
**Why skipped:** Adding GraphQL solely for a surface count is pure bloat. The REST API and MCP server cover all agent access patterns. Revisit only if a significant agent framework requires GraphQL exclusively.
**Resources:** [GraphQL Introspection](https://graphql.org/learn/introspection/)

---

## 78. grpc_reflection_proto_surface [SKIP]

**Goal:** Expose gRPC with server reflection
**Issue:** N/A — Eloquent Poll does not use gRPC
**Why skipped:** No gRPC infrastructure exists. Hono serves HTTP. Adding gRPC requires a separate server process and protobuf toolchain.
**Resources:** [gRPC Reflection](https://grpc.io/docs/guides/reflection/)

---

## 79. web_bot_auth_http_message_signatures_surface [SKIP]

**Goal:** Split out HTTP Message Signatures verification from web_bot_auth_surface
**Issue:** Already covered by `web_bot_auth_surface` (#34)
**Why skipped:** The existing surface handles signature verification. Splitting it adds no scanner value and fragments the implementation.

---

## 80. web_bot_auth_request_mtls_surface [SKIP]

**Goal:** Support mTLS for bot authentication
**Issue:** Infrastructure-level; Render does not expose mTLS configuration to application code
**Why skipped:** mTLS requires TLS termination control. On Render, TLS is handled by the platform. Would require a reverse proxy (e.g., Cloudflare mTLS) in front. Not feasible at the app layer.

---

## 81. promotions_feed_surface [SKIP]

**Goal:** Serve machine-readable promotions/discounts data
**Issue:** Eloquent Poll does not run promotions or discounts
**Why skipped:** Adding an empty "no active promotions" endpoint is noise. Revisit if promotional pricing is ever introduced.

---

# Summary

| Status | Count |
|--------|-------|
| DONE | 40 |
| TODO (Tier 1 — quick wins) | 8 |
| TODO (Tier 2 — moderate effort) | 9 |
| TODO (Tier 3 — platform bundles) | 9 |
| TODO (Tier 4 — larger implementations) | 6 |
| TODO (Tier 5 — commerce, monitor) | 4 |
| SKIP | 5 |
| **Total** | **81** |
