# Ads Library Specification

Language-neutral specification for the `ads` library in the Eloquent monorepo.
This document describes what the library *is* and *does* — not how a particular
language expresses it. An implementation in any language that satisfies this
spec is conformant.

---

## 1. Purpose

The `ads` service is the single point of control for Eloquent's paid and
earned distribution across all channels — paid search, social, programmatic,
directories, agent marketplaces, MCP registries, LLM SEO, content
syndication, and newsletter/podcast sponsorships. It replaces ad-hoc,
manual campaign management with a database-backed service that tracks every
channel, listing, campaign, creative, and dollar of spend.

The service owns:

- **Channel registry** in Postgres: the canonical inventory of every place
  Eloquent can appear — from Google Ads to MCP directories to G2 listings.
  Each channel has a type, cost model, audience profile, integration method,
  and status.
- **Listing management**: submissions to directories, marketplaces, and
  registries. Tracking freshness, approval status, and the LLM cost of
  generating and maintaining each listing.
- **Campaign lifecycle**: creation, budgeting, scheduling, and status
  tracking for paid campaigns across external ad platforms.
- **Creative pipeline**: LLM-powered generation and iteration of ad copy,
  listing descriptions, landing page content, and structured data (schema
  markup, Agent Cards, llms.txt entries). Every creative has a generation
  cost tracked in tokens and dollars.
- **Spend ledger**: actual spend per channel, per campaign, per day.
  Reconciled against external platform reporting APIs.
- **Attribution**: UTM parameter management, conversion tracking
  integration, and channel-to-signup-to-revenue attribution.
- **LLM SEO / GEO orchestration**: content optimization pipeline for
  generative engine optimization — structured content, schema markup,
  brand mention monitoring, and AI crawler policy management.

It is delivered both as:

1. A standalone HTTP service (its own port, its own database role, its own
   schema).
2. An importable library: other services can import type definitions
   (`Channel`, `Campaign`, `Listing`, `Creative`) for use in their own code
   without standing up the HTTP server.

### 1.1 Scope

`ads` owns channel definitions, listing state, campaign metadata, creative
assets, spend tracking, and attribution configuration. It does NOT own
inference dispatch, identity, billing, or the Eloquent product surfaces
themselves.

### 1.2 Account integration boundary

**In-process reads (SELECT on account tables):** Bearer-token resolution
reads `account.api_keys` and `account.specialists` directly via the
hot-path SELECT grant (same pattern as `complete`, `models`, and `agents`).

**HTTP writes (delegated to ACCOUNT_BASE_URL):** None in v1. The ads
service does not create specialists or modify account state. It reads
account data for auth only.

### 1.3 What this service does NOT own

- **Product surfaces.** `surfaces`, `complete`, `models`, `polls`, and
  `account` own their own web pages, APIs, and agent discovery endpoints.
  The ads service drives traffic *to* those surfaces; it does not modify
  them. (Exception: it may recommend structured data additions via the
  GEO pipeline, but the owning service applies them.)
- **Identity, billing, keys.** Account, as always.
- **Inference dispatch.** Complete. The ads service *uses* LLMs (via
  complete) for creative generation and content optimization, but it does
  not route inference for external callers.
- **Analytics/telemetry collection.** Axiom and external analytics
  platforms collect raw events. The ads service reads aggregated attribution
  data; it does not instrument page views or API calls.
- **External ad platform execution.** The ads service tracks campaigns
  and reconciles spend, but v1 does not programmatically create or modify
  campaigns on Google Ads, LinkedIn, etc. Campaign execution happens in
  the external platform UI. Future versions may integrate platform APIs
  for automated bidding and creative rotation.

### 1.4 The LLM cost principle

Every channel — even "free" directories — costs money because Eloquent
uses LLMs for everything: writing listing descriptions, generating
structured data, crafting ad copy, producing schema markup, composing
Agent Cards. The ads service tracks these LLM generation costs alongside
traditional media spend. A "free" Product Hunt listing that required 50k
tokens of Claude output to write, iterate, and format has a real cost
that the spend ledger captures.

### 1.5 How sibling services interact

- **complete**: The ads service calls `complete` to generate creatives
  (ad copy, listing descriptions, structured content). Token usage is
  tracked as generation cost.
- **surfaces**: The ads service reads surface definitions from sibling
  services to understand what landing pages and agent endpoints exist.
  GEO recommendations may suggest structured data additions to those
  surfaces.
- **models**: Not directly. The ads service uses `complete` for
  generation; model selection is complete's concern.
- **account**: Auth reads only. The ads service uses the same bearer
  token resolution as other services.

### 1.6 Non-goals

- **Not an ad server.** The ads service does not serve display ads to
  Eloquent's own users. It manages Eloquent's outbound advertising.
- **Not a CMS.** Landing pages and product content live in their owning
  services. The ads service generates *ad creatives and listing content*,
  not product pages.
- **Not a BI tool.** It stores attribution data and spend, but
  dashboarding and deep analytics are external (Axiom, spreadsheets,
  or a future analytics service).
- **Not an ad exchange or marketplace.** This is an advertiser-side tool,
  not a publisher-side one.

---

## 2. Channel landscape

The channel registry is the heart of the service. Every place Eloquent
can appear is a channel row. This section documents the 2026 landscape
by category.

### 2.1 Paid search

| Channel | Cost model | 2026 benchmark | Notes |
|---------|-----------|----------------|-------|
| Google Ads (Search) | CPC auction | $8.86 avg CPC for B2B SaaS; high-intent AI keywords exceed $75 CPC. CPA avg $1,267 | AI Overviews appear in 60%+ of searches. Ads appear in 25.5% of AI Mode results. Performance Max and AI Max for Search are the campaign types eligible for AI Overview placement. |
| Google Ads (AI Overviews) | CPC (inline) | 18% higher engagement, 35% higher CPC vs traditional search | Contextual ads inside AI-generated paragraphs as citations and recommendations. Requires Performance Max, Shopping, or broad match Search campaigns. |
| Microsoft / Bing Ads | CPC auction | $1.54 avg CPC; 30-50% lower than Google for B2B SaaS | Built-in LinkedIn profile targeting (job title, company, industry). Business-skewing audience. Highest ROI paid search channel for B2B SaaS on a CPC basis. |

**Perplexity note:** Perplexity abandoned advertising entirely in February
2026, citing trust concerns. No AI-native search advertising channel
exists at scale besides Google AI Overviews.

### 2.2 Social media

| Channel | Cost model | 2026 benchmark | Notes |
|---------|-----------|----------------|-------|
| LinkedIn | CPC / CPL | CPC $5-$15; CPL $50-$130 via Lead Gen Forms; ROAS 121% vs 67% Google Search | 3-5x higher ACV per lead than Google Ads. Best for enterprise/CTO/VP Engineering targeting. Lead Gen Forms reduce CPL 25-35%. |
| Reddit | CPC / CPM | CPC $0.50-$3.00; CPM $3-$8 | r/MachineLearning, r/artificial, r/SaaS. "Max campaigns" with AI targeting (15% CPA reduction). Authenticity-dependent — overtly promotional content fails. $5/day minimum, $500-$1,500 for initial testing. |
| Twitter/X | CPC / CPM | Lower CPMs than LinkedIn, weaker B2B targeting | Developer awareness campaigns. Less reliable attribution. |

### 2.3 Programmatic / display

| Channel | Cost model | Notes |
|---------|-----------|-------|
| StackAdapt | CPM / CPC (DSP) | Fastest-growing B2B DSP. "Ivy" AI campaign optimization. Data Hub for first-party ABM targeting. |
| Demandbase / 6sense | CPM + intent data | Intent-based targeting — identifies accounts actively researching AI solutions. Person-level targeting eliminates wasted spend. |
| Yahoo DSP | CPM / CPC | Agentic AI capabilities. "Yours, Mine, and Ours" framework for custom model integration. |

Global programmatic ad spend: $725B in 2026, ~90% of all digital display.

### 2.4 Developer-focused channels

| Channel | Cost model | 2026 benchmark | Notes |
|---------|-----------|----------------|-------|
| daily.dev | CPM / CPC | CPM $8-$20; CPC $0.50-$2.50 | 1.2M+ developers. Native in-feed ads, Branded Tags, Keyword Spotlights, newsletter sponsorships. 2-5x engagement vs standard display. |
| Stack Overflow | CPM / direct deal | CPM $25-$50+; CPC $2-$8 | Primarily sales-rep deals, not self-serve. Sponsored Collectives, newsletter sponsorships. Developer traffic shifted due to AI tools, but SO content feeds LLM training data — presence improves LLM citation probability. |
| GitHub Sponsors | Sponsorship | Variable | 49,000 developers funded, $50M+ paid out. Brand exposure via open-source funding. GitHub Marketplace/Actions listings for workflow integration. |
| Hacker News | Organic only | Free (Show HN) | No self-serve ad product. YC companies get small hiring ads. Show HN posts require genuinely interesting technical content. |

### 2.5 AI tool directories

Directories with high domain authority contribute to both traditional SEO
and LLM training data, improving discoverability in AI-generated answers.
Most offer free basic listings with paid featured tiers.

| Directory | Scale | Cost model |
|-----------|-------|-----------|
| There's An AI For That | 1.8M+ readers | Free basic; paid featured. Largest AI directory + newsletter. |
| RankmyAI | 62,000+ solutions | Free | Largest independent directory with data-driven rankings. |
| TopAI.tools | 19,000+ tools | Free basic | Searchable by use case. |
| PoweredByAI.app | 10,000+ tools | Free | Updated daily, 38+ categories. |
| ToolDirectory.AI | 2,312+ tools | Free | Curated across 38 categories. |
| AI Tools Directory | 1,000+ tools | Free | Ranked and compared. |
| TheAISurf | Meta-directory | $50-$500 (blast submission) | Submits to 200+ AI directories at once. |
| Product Hunt | Free launch | Free (high prep cost) | Most competitive AI category. 800-1,200 upvotes needed for #1. Warm audience of 500-1,000 followers recommended before launch. |

### 2.6 Agent marketplaces

Every major cloud vendor shipped an agent marketplace in 2025-2026.
Listing costs vary from free to enterprise spend commitments.

#### Enterprise marketplaces

| Platform | Cost model | Notes |
|----------|-----------|-------|
| Salesforce AgentExchange | Revenue sharing | Enterprise agents for Salesforce ecosystem. |
| Google Agentspace / Gemini Enterprise | Enterprise agreement | Agent marketplace within Google Cloud. |
| Microsoft Marketplace (Copilot) | Revenue sharing | Copilot agents and extensions for M365. |
| AWS Bedrock Marketplace | Enterprise agreement | Agent marketplace within Bedrock ecosystem. |

#### Developer-first marketplaces

| Platform | Cost model | Notes |
|----------|-----------|-------|
| Claude Marketplace | Enterprise spend commitment | Limited preview. Launch partners include GitLab, Harvey, Lovable, Replit, Rogo, Snowflake. Not pay-per-listing. |
| GPT Store | Free (ChatGPT Plus sub) | Custom GPTs replaced plugin system. Discovery algorithm favors high usage/ratings. OpenAI testing ads for non-subscribers. |
| Hugging Face Spaces | Free | Open-source model and agent hosting/discovery. |
| LangChain Hub | Free | Agent chains and prompt templates. |
| Vercel Agent Gallery | Free | Frontend/fullstack AI agents. |
| Cloudflare AI Marketplace | Free | Edge-deployed AI agents. |

AI agent market projected to reach $50B by 2030. Gartner 2026: only 17%
of organizations have deployed AI agents, but 60%+ expect to within two
years.

### 2.7 MCP server directories

The Model Context Protocol ecosystem has exploded to 5,000+ community
servers tracked across registries. All listings are free. These are the
primary mechanism by which AI agents discover and connect to external
tools and services — being listed means agents can find and use Eloquent
programmatically.

| Directory | Scale | Notes |
|-----------|-------|-------|
| PulseMCP | 16,820+ servers | Updated daily; largest directory. |
| MCP.Directory | 3,000+ servers | One-click install for Cursor, VS Code, Claude Desktop, Claude Code, Codex, ChatGPT. |
| mcp.so | Community-driven | Central hub for sharing and discovering MCP servers. |
| MCP Server Finder | Comprehensive | Detailed capabilities, integration methods, security features. |
| mcpserverdirectory.org | Growing | Searchable by tags, features, keywords. |
| mcp-server-directory.com | Growing | Servers and clients with detailed info. |
| AI Agents List | 593+ MCP servers | Curated subset. |
| claudemarketplaces.com | 20,300+ skills, 9,900+ MCP servers | Community aggregator. |

### 2.8 Review / listing platforms

G2 acquired Capterra, Software Advice, and GetApp from Gartner for $110M
in February 2026, consolidating the review landscape.

| Platform | Free tier | Paid tiers | Notes |
|----------|----------|-----------|-------|
| G2 | Basic profile | Starter ~$2,300/yr; Enterprise $17,500-$32,000+/yr | Reviews feed LLM training data — strong profile increases AI citation probability. |
| Capterra (G2-owned) | Basic profile | PPC starting $2/click, $500/mo minimum | Now part of G2 portfolio. |
| TrustRadius | Limited | ~$30,000/yr (enterprise) | Skip until enterprise revenue. |
| Gartner Peer Insights | Basic profile | Enterprise-focused | Optional unless targeting enterprise IT. |

### 2.9 LLM SEO / Generative Engine Optimization (GEO)

Not a channel per se, but a cross-cutting optimization discipline. AI
search visitors are 4.4x more valuable than traditional organic visitors.
Google AI Overviews now appear in 60%+ of searches, compressing organic
click-through and making LLM citation the new ranking game.

**Optimization axes:**

| Axis | Description | LLM cost |
|------|-------------|----------|
| Structured content | Answer-first content with clear H2/H3 hierarchies for LLM extraction. | Medium — rewriting existing content. |
| Schema markup / JSON-LD | Machine-readable site map for AI models. | Low — template generation. |
| Original research | LLMs prefer novel content; derivative content is already absorbed. | High — data analysis, synthesis, writing. |
| Brand mentions | Branded web mentions correlate most strongly with AI Overview inclusion. | Medium — outreach content, guest posts, directory listings. |
| Content freshness | LLMs prefer 2025-2026 sources for time-sensitive topics. "Last Updated" stamps, stat refreshes every 6 months. | Low — scheduled rewrites. |
| AI crawler policy | robots.txt allowing GPTBot, ClaudeBot, etc. | Zero — configuration only. |
| Agent discovery endpoints | llms.txt, /.well-known/agent, /api/surfaces, A2A Agent Cards. | Low — already built via `eloquentsurfaces`. |

### 2.10 Content syndication

| Platform | Differentiator |
|----------|---------------|
| TechTarget Priority Engine | 150+ tech publications; 3.6x response rate lift. |
| DemandScience | Intent-data-driven distribution. |
| NetLine | Self-serve whitepaper/ebook syndication. |
| Foundry (IDG) | CIO, Computerworld, InfoWorld publisher network. |

### 2.11 Newsletter and podcast sponsorships

#### Newsletters

| Newsletter | Subscribers | Est. cost/issue | Notes |
|-----------|------------|----------------|-------|
| TLDR (flagship) | 5,000,000+ | $5,000-$15,000 | 42%+ open rates; up to 52x ROI. $3,000 minimum, 3-issue minimum. |
| TLDR AI | 920K-1.25M | $3,000-$8,000 | Standalone technical AI newsletter. |
| The Rundown AI | 2,000,000+ | $15,000-$25,000 | Largest dedicated AI newsletter. |
| Ben's Bites | ~163K | $1,000-$3,000 | Curated AI industry news. |

General benchmark: $20-$80 CPM for segmented audiences. 1-3% CTR for
opted-in audiences.

#### Podcasts

Dynamic ad insertion: $12-$22 CPM. Host-read sponsorships: $20-$80+ CPM.
Global podcast ad spend: $5.5B projected for 2026. Notable AI podcasts:
Everyday AI, Practical AI, The AI Podcast (NVIDIA), Latent Space, Eye on AI.

### 2.12 Agent-to-agent discovery protocols

Emerging protocols where agents discover other agents' services without
human intermediation. Free to participate, high engineering investment.

| Protocol | Owner | Purpose |
|----------|-------|---------|
| MCP (Model Context Protocol) | Anthropic / Linux Foundation | Agent-to-tool connections. De-facto standard. Eloquent already publishes MCP surfaces via `eloquentsurfaces`. |
| A2A (Agent-to-Agent) | Google | Agent-to-agent discovery and delegation. 50+ launch partners. "Agent Cards" describe capabilities, auth, skills. |
| ACP (Agent Communication Protocol) | Emerging | Specialized agent communication. |

Publishing an MCP server makes Eloquent discoverable to any MCP-aware
agent. Publishing an A2A Agent Card makes Eloquent discoverable in
Google's ecosystem. Both are free open protocols requiring engineering
investment only.

---

## 3. Database ownership

The service owns the `ads` schema in a shared Postgres deployment. The
spec treats the store generically: tables define a **data shape**, not DDL.

### 3.1 Provisioning

A separate bootstrap step creates the role `ads`, the schema `ads` owned
by that role, and a `search_path`. The role is granted `SELECT` on
`account.api_keys` and `account.specialists` (§1.2). It is granted nothing
else outside its own schema.

### 3.2 Channel registry

#### Table: `channel_categories`

Top-level grouping for channels.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `text` | PRIMARY KEY (e.g. `paid_search`, `social`, `directory`, `mcp_registry`, `agent_marketplace`, `review_platform`, `newsletter`, `podcast`, `content_syndication`, `programmatic`, `developer`, `protocol`) |
| `display_name` | `text` | NOT NULL |
| `description` | `text` | nullable |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

~12 rows. Matches the categories in §2.

#### Table: `channels`

Every place Eloquent can appear.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `text` | PRIMARY KEY (snake_case, e.g. `google_ads_search`, `pulsemcp`, `g2`, `tldr_newsletter`) |
| `category_id` | `text` | NOT NULL, FK → `channel_categories(id)` |
| `display_name` | `text` | NOT NULL |
| `url` | `text` | nullable — primary URL for the channel |
| `cost_model` | `text` | NOT NULL, CHECK in `('cpc', 'cpm', 'cpl', 'flat_fee', 'revenue_share', 'free', 'enterprise_agreement', 'sponsorship')` |
| `is_paid` | `boolean` | NOT NULL — true if the channel requires direct media spend (excludes LLM generation costs) |
| `has_llm_cost` | `boolean` | NOT NULL, default `true` — true if maintaining presence requires LLM-generated content |
| `audience_type` | `text` | NOT NULL, CHECK in `('developer', 'enterprise_buyer', 'agent', 'general_tech', 'mixed')` |
| `audience_size_estimate` | `integer` | nullable — rough monthly reach |
| `integration_method` | `text` | NOT NULL, CHECK in `('web_ui', 'api', 'github_pr', 'web_form', 'email', 'manual', 'protocol')` |
| `benchmark_cpc` | `numeric` | nullable — 2026 reference CPC in USD |
| `benchmark_cpm` | `numeric` | nullable — 2026 reference CPM in USD |
| `benchmark_cpl` | `numeric` | nullable — 2026 reference CPL in USD |
| `notes` | `text` | nullable — editorial notes, quirks, caveats |
| `priority` | `text` | NOT NULL, default `'evaluate'`, CHECK in `('active', 'planned', 'evaluate', 'parked')` |
| `is_active` | `boolean` | NOT NULL, default `true` |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

~80-100 rows at seed time, covering every channel documented in §2.

Indexes:
- `channels_category` on `(category_id)`.
- `channels_priority` on `(priority)` WHERE `is_active = true`.
- `channels_audience` on `(audience_type)`.

### 3.3 Listings

#### Table: `listings`

A presence on a specific channel — a directory entry, a marketplace
listing, an MCP registration, a review profile.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `channel_id` | `text` | NOT NULL, FK → `channels(id)` |
| `target_service` | `text` | NOT NULL, CHECK in `('complete', 'polls', 'models', 'surfaces', 'account', 'platform')` — which Eloquent service this listing promotes |
| `external_url` | `text` | nullable — URL of the live listing |
| `external_id` | `text` | nullable — ID in the external platform |
| `status` | `text` | NOT NULL, default `'draft'`, CHECK in `('draft', 'submitted', 'pending_review', 'live', 'rejected', 'expired', 'archived')` |
| `title` | `text` | NOT NULL |
| `description` | `text` | nullable — the listing body text |
| `structured_data` | `jsonb` | NOT NULL, default `'{}'` — schema markup, Agent Card JSON, metadata fields required by the platform |
| `submitted_at` | `timestamptz` | nullable |
| `approved_at` | `timestamptz` | nullable |
| `expires_at` | `timestamptz` | nullable |
| `last_refreshed_at` | `timestamptz` | nullable — last time content was regenerated |
| `refresh_interval_days` | `integer` | nullable — how often to regenerate (GEO freshness) |
| `generation_token_count` | `integer` | NOT NULL, default `0` — total tokens used to generate this listing |
| `generation_cost_usd` | `numeric` | NOT NULL, default `0` — estimated USD cost of LLM generation |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `listings_channel` on `(channel_id)`.
- `listings_service` on `(target_service)`.
- `listings_status` on `(status)` WHERE `status NOT IN ('archived')`.
- `listings_refresh` on `(last_refreshed_at)` WHERE `refresh_interval_days IS NOT NULL AND status = 'live'`.

### 3.4 Campaigns

#### Table: `campaigns`

A paid campaign on an external platform.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `channel_id` | `text` | NOT NULL, FK → `channels(id)` |
| `target_service` | `text` | NOT NULL, CHECK in `('complete', 'polls', 'models', 'surfaces', 'account', 'platform')` |
| `name` | `text` | NOT NULL |
| `external_campaign_id` | `text` | nullable — ID in the external ad platform |
| `status` | `text` | NOT NULL, default `'draft'`, CHECK in `('draft', 'active', 'paused', 'completed', 'cancelled')` |
| `objective` | `text` | NOT NULL, CHECK in `('awareness', 'traffic', 'signups', 'api_usage', 'listing_presence')` |
| `budget_daily_usd` | `numeric` | nullable |
| `budget_total_usd` | `numeric` | nullable |
| `budget_spent_usd` | `numeric` | NOT NULL, default `0` — running total, reconciled from spend ledger |
| `targeting_notes` | `text` | nullable — audience targeting description |
| `landing_url` | `text` | nullable — destination URL with UTM params |
| `starts_at` | `timestamptz` | nullable |
| `ends_at` | `timestamptz` | nullable |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `campaigns_channel` on `(channel_id)`.
- `campaigns_status` on `(status)` WHERE `status IN ('active', 'paused')`.
- `campaigns_service` on `(target_service)`.

### 3.5 Creatives

#### Table: `creatives`

An ad copy variant, listing description draft, or content piece. Every
creative tracks its LLM generation provenance.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `campaign_id` | `uuid` | nullable, FK → `campaigns(id)` — null for listing-only creatives |
| `listing_id` | `uuid` | nullable, FK → `listings(id)` — null for campaign-only creatives |
| `creative_type` | `text` | NOT NULL, CHECK in `('headline', 'body_copy', 'description', 'cta', 'image_prompt', 'structured_data', 'landing_page', 'email', 'social_post', 'agent_card', 'llms_txt_entry')` |
| `content` | `text` | NOT NULL |
| `variant_label` | `text` | nullable — A/B test label (e.g. `'A'`, `'B'`, `'technical'`, `'business'`) |
| `status` | `text` | NOT NULL, default `'draft'`, CHECK in `('draft', 'approved', 'active', 'paused', 'retired')` |
| `generation_model` | `text` | nullable — model used to generate (e.g. `claude-sonnet-4`) |
| `generation_prompt_hash` | `text` | nullable — SHA-256 of the prompt used |
| `generation_token_count` | `integer` | NOT NULL, default `0` |
| `generation_cost_usd` | `numeric` | NOT NULL, default `0` |
| `performance_impressions` | `integer` | NOT NULL, default `0` |
| `performance_clicks` | `integer` | NOT NULL, default `0` |
| `performance_conversions` | `integer` | NOT NULL, default `0` |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |
| `updated_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `creatives_campaign` on `(campaign_id)` WHERE `campaign_id IS NOT NULL`.
- `creatives_listing` on `(listing_id)` WHERE `listing_id IS NOT NULL`.
- `creatives_status` on `(status)`.

Constraint: at least one of `campaign_id` or `listing_id` must be non-null.

### 3.6 Spend ledger

#### Table: `spend_entries`

Daily spend records per campaign or listing, reconciled against external
platform reporting.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `campaign_id` | `uuid` | nullable, FK → `campaigns(id)` |
| `listing_id` | `uuid` | nullable, FK → `listings(id)` |
| `channel_id` | `text` | NOT NULL, FK → `channels(id)` |
| `spend_date` | `date` | NOT NULL |
| `media_spend_usd` | `numeric` | NOT NULL, default `0` — actual platform spend |
| `llm_spend_usd` | `numeric` | NOT NULL, default `0` — LLM generation/maintenance costs |
| `platform_fee_usd` | `numeric` | NOT NULL, default `0` — platform listing fees, subscriptions |
| `total_spend_usd` | `numeric` | GENERATED ALWAYS AS (`media_spend_usd` + `llm_spend_usd` + `platform_fee_usd`) STORED |
| `impressions` | `integer` | NOT NULL, default `0` |
| `clicks` | `integer` | NOT NULL, default `0` |
| `conversions` | `integer` | NOT NULL, default `0` |
| `source` | `text` | NOT NULL, CHECK in `('manual', 'api_import', 'estimated')` |
| `notes` | `text` | nullable |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `spend_channel_date` on `(channel_id, spend_date)`.
- `spend_campaign_date` on `(campaign_id, spend_date)` WHERE `campaign_id IS NOT NULL`.
- UNIQUE on `(campaign_id, spend_date)` WHERE `campaign_id IS NOT NULL`.
- UNIQUE on `(listing_id, spend_date)` WHERE `listing_id IS NOT NULL AND campaign_id IS NULL`.

### 3.7 Attribution

#### Table: `utm_configs`

UTM parameter templates per channel/campaign combination.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `campaign_id` | `uuid` | nullable, FK → `campaigns(id)` |
| `channel_id` | `text` | NOT NULL, FK → `channels(id)` |
| `utm_source` | `text` | NOT NULL |
| `utm_medium` | `text` | NOT NULL |
| `utm_campaign` | `text` | NOT NULL |
| `utm_term` | `text` | nullable |
| `utm_content` | `text` | nullable |
| `full_url` | `text` | NOT NULL — assembled landing URL with params |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `utm_channel` on `(channel_id)`.
- `utm_campaign` on `(campaign_id)` WHERE `campaign_id IS NOT NULL`.

### 3.8 GEO audit trail

#### Table: `geo_audits`

Records of LLM SEO / GEO optimization actions taken.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | `uuid` | PRIMARY KEY |
| `target_service` | `text` | NOT NULL |
| `target_url` | `text` | NOT NULL — the page or endpoint audited |
| `audit_type` | `text` | NOT NULL, CHECK in `('schema_markup', 'content_structure', 'freshness_check', 'crawler_policy', 'brand_mention_scan', 'agent_discovery')` |
| `findings` | `jsonb` | NOT NULL — structured audit results |
| `recommendations` | `jsonb` | NOT NULL — suggested changes |
| `applied` | `boolean` | NOT NULL, default `false` |
| `applied_at` | `timestamptz` | nullable |
| `generation_token_count` | `integer` | NOT NULL, default `0` |
| `generation_cost_usd` | `numeric` | NOT NULL, default `0` |
| `created_at` | `timestamptz` | NOT NULL, default `<now>` |

Indexes:
- `geo_audits_service` on `(target_service)`.
- `geo_audits_type` on `(audit_type)`.
- `geo_audits_pending` on `(applied)` WHERE `applied = false`.

---

## 4. Environment configuration

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | yes | — | Postgres connection (`ads` role). |
| `COMPLETE_BASE_URL` | no | `http://complete:3000` | Origin of the complete service for LLM generation. |
| `ELOQUENT_API_KEY` | yes | — | Master key for admin routes and service-to-service callers. |
| `APP_BASE_URL` | no | `http://localhost:3000` | Public origin (used in surfaces config and CORS). |
| `PORT` | no | `3000` | HTTP listen port. |
| `NODE_ENV` | no | `development` | Production mode gates logging format. |

**Hardcoded constants (not env vars in v1):**

| Constant | Value | Purpose |
|----------|-------|---------|
| `LISTING_REFRESH_CHECK_INTERVAL_MS` | `86400000` | How often to scan for stale listings (24h). |
| `DEFAULT_REFRESH_INTERVAL_DAYS` | `90` | Default listing refresh cadence. |
| `MAX_PAGE_SIZE` | `100` | Maximum items returned per list request. |
| `DEFAULT_PAGE_SIZE` | `50` | Default items returned per list request. |

---

## 5. Authentication

Same pattern as models (§4 of `lib/models/spec/SPEC.md`).

### 5.1 Bearer token resolution

Read the `Authorization: Bearer <token>` header. If `token` equals
`ELOQUENT_API_KEY`, the request is authed as master. Otherwise, hash the
token (SHA-256 hex), look up in `account.api_keys`, check key gates
(`revoked_at`, `expires_at`) and specialist gates (`disabled_at`), and
attach `specialistId` to context.

### 5.2 Authorization

- **Read** (`GET /api/channels`, `GET /api/listings`, etc.): master key
  only. Distribution data is operator-internal, not exposed to arbitrary
  API key holders.
- **Write** (all `POST`, `PATCH`, `DELETE`): master key only.
- **GEO audits**: master key only.

All ads service endpoints are admin-only in v1. There is no per-specialist
access pattern — this is an operator tool.

---

## 6. Channel strategy engine

### 6.1 Channel scoring

Each channel is scored on four dimensions to prioritize spend allocation:

| Dimension | Weight | Source |
|-----------|--------|--------|
| **Audience fit** | 0.35 | Manual rating: how well the channel's audience matches Eloquent's ICP (AI-building developers, enterprise AI buyers, autonomous agents). |
| **Cost efficiency** | 0.25 | Computed from benchmark CPCs/CPMs relative to expected conversion rates. |
| **Agent discoverability** | 0.25 | Does presence on this channel improve the probability of Eloquent being cited by LLMs or discovered by autonomous agents? |
| **Effort/maintenance** | 0.15 | Inverse of ongoing LLM + human effort required to maintain presence. |

Scores are stored as columns on the `channels` table (added via
`ALTER TABLE` or in the initial schema):

| Column | Type | Constraints |
|--------|------|-------------|
| `score_audience_fit` | `numeric` | nullable, 0-100 |
| `score_cost_efficiency` | `numeric` | nullable, 0-100 |
| `score_agent_discoverability` | `numeric` | nullable, 0-100 |
| `score_effort_maintenance` | `numeric` | nullable, 0-100 |
| `score_composite` | `numeric` | GENERATED ALWAYS AS weighted sum, STORED |

### 6.2 Recommended channel tiers

Based on landscape analysis, the following prioritization applies to
Eloquent's current stage (pre-revenue, developer-focused, agent-native):

**Tier 1 — Activate immediately (free or near-free, high leverage):**
- All MCP directories (§2.7) — agents discover Eloquent programmatically
- AI tool directories (§2.5) — backlinks feed LLM training data
- G2 + Capterra free profiles (§2.8) — reviews feed LLM citations
- Product Hunt launch (§2.5) — one-time burst
- A2A Agent Card publication (§2.12) — protocol-level discovery
- GEO baseline audit (§2.9) — structured content, schema markup, crawler policy

**Tier 2 — Test with small budgets ($500-$2,000/month):**
- Microsoft/Bing Ads (§2.1) — lowest CPC, LinkedIn targeting built in
- Reddit (§2.2) — cheap, developer audience, authenticity required
- daily.dev (§2.4) — developer-native, good CPMs
- TLDR newsletter (§2.11) — high ROI, 3-issue minimum at $3k

**Tier 3 — Scale with revenue ($2,000-$10,000/month):**
- Google Ads with AI Overview targeting (§2.1)
- LinkedIn (§2.2) — enterprise targeting, higher ACV
- Stack Overflow Sponsored Collectives (§2.4)
- Content syndication via NetLine/TechTarget (§2.10)

**Tier 4 — Enterprise stage ($10,000+/month):**
- Programmatic via StackAdapt/Demandbase (§2.3)
- Claude Marketplace (§2.6) — requires Anthropic spend commitment
- Enterprise agent marketplaces (§2.6)
- The Rundown AI / premium newsletter sponsorships (§2.11)
- G2 paid tiers (§2.8)

**Parked — monitor but do not invest:**
- Perplexity (abandoned ads, subscription-only)
- TrustRadius (too expensive pre-enterprise)
- Gartner Peer Insights (enterprise-only)

---

## 7. Creative pipeline

### 7.1 Generation flow

The creative pipeline uses `complete` for all LLM generation:

1. **Brief assembly.** Collect inputs: channel requirements (character
   limits, format constraints, tone expectations), target service profile
   (from `eloquentsurfaces` ServiceProfile), campaign objective, audience
   type, and any A/B variant instructions.
2. **Prompt construction.** Build a system prompt with channel-specific
   formatting rules and a user prompt with the brief. Prompts are
   versioned by hash and stored with the creative.
3. **Generation.** Call `complete` with the assembled prompt. Track token
   usage (input + output) and compute cost using the model's pricing
   from `models`.
4. **Review.** Creative is created in `draft` status. Operator reviews
   and advances to `approved`.
5. **Deployment.** Operator copies approved creative to the external
   platform. (v1 is manual; future versions may use platform APIs.)

### 7.2 Creative types

| Type | Use case | Typical token cost |
|------|----------|-------------------|
| `headline` | Paid search ads, social ad titles | 100-500 |
| `body_copy` | Ad body text, expanded text ads | 500-2,000 |
| `description` | Directory/marketplace listing descriptions | 1,000-5,000 |
| `cta` | Call-to-action text variants | 50-200 |
| `image_prompt` | Prompts for image generation (delegated to external tools) | 200-500 |
| `structured_data` | Schema.org JSON-LD, Agent Card JSON, OpenAPI excerpts | 500-3,000 |
| `landing_page` | Landing page copy (not full HTML — just the text content) | 2,000-10,000 |
| `email` | Outreach emails for directory submissions, partnership inquiries | 500-2,000 |
| `social_post` | Organic social media posts (Show HN, Reddit, Twitter) | 500-2,000 |
| `agent_card` | A2A Agent Card JSON for protocol-level discovery | 500-2,000 |
| `llms_txt_entry` | Entry for llms.txt files on partner sites | 200-500 |

### 7.3 LLM cost tracking

Every creative and listing tracks:
- `generation_model`: which model was used
- `generation_token_count`: total tokens (input + output)
- `generation_cost_usd`: estimated cost based on model pricing at time
  of generation
- `generation_prompt_hash`: SHA-256 of the prompt, for deduplication
  and versioning

The spend ledger (§3.6) aggregates LLM costs alongside media spend,
giving a true total cost of presence on each channel.

---

## 8. GEO pipeline

### 8.1 Audit cycle

The GEO pipeline runs periodic audits on Eloquent's web surfaces:

1. **Crawl.** Fetch the target URL and extract structured data, heading
   hierarchy, schema markup, and content freshness signals.
2. **Analyze.** Pass the extracted content to an LLM with a GEO audit
   prompt. The LLM evaluates against the optimization axes from §2.9
   and produces structured findings and recommendations.
3. **Record.** Store the audit in `geo_audits` with findings,
   recommendations, and generation costs.
4. **Review.** Operator reviews recommendations. If approved, the owning
   service applies the changes. The audit is marked `applied = true`.

### 8.2 Audit types

| Type | What it checks |
|------|---------------|
| `schema_markup` | Presence and correctness of JSON-LD, OpenGraph, structured data. |
| `content_structure` | Heading hierarchy, answer-first patterns, LLM-extractable layout. |
| `freshness_check` | Last-modified dates, "Last Updated" stamps, stale statistics. |
| `crawler_policy` | robots.txt rules for GPTBot, ClaudeBot, Googlebot, etc. |
| `brand_mention_scan` | Search for Eloquent mentions across indexed web, track citation count. |
| `agent_discovery` | Verify llms.txt, /.well-known/agent, /api/surfaces, MCP endpoints are live and correct. |

### 8.3 Surfaces covered

Every Eloquent service with a public origin gets audited:

| Service | Origin | Priority |
|---------|--------|----------|
| `surfaces` | surfaces.eloquentanalytics.com | High — reference site, agent discovery hub |
| `complete` | complete.eloquentanalytics.com | High — primary product API |
| `polls` | polls.eloquentanalytics.com, poll.eloquentanalytics.com | Medium |
| `account` | account.eloquentanalytics.com | Medium — identity/billing |
| `models` | models.eloquentanalytics.com | Medium — model catalog |

---

## 9. HTTP surface

All routes are under `/api`. Responses are JSON. All routes require
master key authentication.

### 9.1 `GET /health`

Unauthenticated. Returns `{ status, service, db, timestamp }`.

### 9.2 Channels

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/channels` | List channels with filtering by category, audience, priority, is_paid |
| `GET` | `/api/channels/:id` | Channel detail with score breakdown |
| `POST` | `/api/channels` | Create channel |
| `PATCH` | `/api/channels/:id` | Update channel metadata or scores |

### 9.3 Listings

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/listings` | List listings with filtering by channel, service, status |
| `GET` | `/api/listings/:id` | Listing detail with creative history |
| `POST` | `/api/listings` | Create listing |
| `PATCH` | `/api/listings/:id` | Update listing (status, content, refresh schedule) |
| `POST` | `/api/listings/:id/generate` | Generate or regenerate listing content via LLM |
| `GET` | `/api/listings/stale` | List listings due for refresh |

### 9.4 Campaigns

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/campaigns` | List campaigns with filtering by channel, service, status |
| `GET` | `/api/campaigns/:id` | Campaign detail with creatives and spend |
| `POST` | `/api/campaigns` | Create campaign |
| `PATCH` | `/api/campaigns/:id` | Update campaign |

### 9.5 Creatives

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/creatives` | List creatives with filtering by campaign, listing, type, status |
| `GET` | `/api/creatives/:id` | Creative detail |
| `POST` | `/api/creatives` | Create creative manually |
| `POST` | `/api/creatives/generate` | Generate creative via LLM with a brief |
| `PATCH` | `/api/creatives/:id` | Update creative (status, content, performance metrics) |

### 9.6 Spend

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/spend` | Query spend with filtering by channel, campaign, date range |
| `GET` | `/api/spend/summary` | Aggregated spend by channel, by month, with ROI metrics |
| `POST` | `/api/spend` | Record spend entry (manual or API import) |

### 9.7 UTM

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/utm` | List UTM configs |
| `POST` | `/api/utm` | Create UTM config for a channel/campaign |
| `GET` | `/api/utm/:id/url` | Get assembled tracking URL |

### 9.8 GEO

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/geo/audits` | List audits with filtering by service, type, applied status |
| `GET` | `/api/geo/audits/:id` | Audit detail with findings and recommendations |
| `POST` | `/api/geo/audit` | Run a new GEO audit on a target URL |
| `PATCH` | `/api/geo/audits/:id` | Mark audit as applied |

### 9.9 Dashboard aggregates

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/dashboard/overview` | Total spend (media + LLM + platform), active campaigns, live listings, pending audits |
| `GET` | `/api/dashboard/channels` | Per-channel summary: listings count, active campaigns, total spend, composite score |
| `GET` | `/api/dashboard/roi` | Channel-level ROI: spend vs conversions vs estimated revenue contribution |

---

## 10. Backend tool catalog

One tool per API route group, registered with `lib/surfaces`:

`list_channels`, `get_channel`, `create_channel`, `update_channel`,
`list_listings`, `get_listing`, `create_listing`, `update_listing`,
`generate_listing`, `list_stale_listings`,
`list_campaigns`, `get_campaign`, `create_campaign`, `update_campaign`,
`list_creatives`, `get_creative`, `create_creative`, `generate_creative`, `update_creative`,
`query_spend`, `spend_summary`, `record_spend`,
`list_utm`, `create_utm`, `get_tracking_url`,
`list_geo_audits`, `get_geo_audit`, `run_geo_audit`, `apply_geo_audit`,
`dashboard_overview`, `dashboard_channels`, `dashboard_roi`.

---

## 11. Surfaces (delegated to `eloquentsurfaces`)

Mirror of sibling service patterns. The service registers `builtinSurfaces`
from `eloquentsurfaces`, supplies a `ServiceProfile` (§12) and two
prebuilt distributions.

| Face | Path | How it's mounted |
|------|------|-----------------|
| agent | `GET /` | `eloquentsurfaces` distribution mechanism |
| API | `GET /api/*` | Hono route handlers (§9) |
| human | `GET /app`, `/app/*` | `@hono/node-server/serve-static` |

---

## 12. ServiceProfile

```ts
const adsServiceProfile: ServiceProfile = {
  coreClaim: "Paid media and distribution management for Eloquent services",
  tagline:
    "Track every channel, listing, campaign, creative, and dollar of spend " +
    "across paid search, directories, agent marketplaces, and LLM SEO.",
  summary:
    "Manage Eloquent's presence across 80+ distribution channels: paid search, " +
    "social, programmatic, AI tool directories, MCP registries, agent " +
    "marketplaces, review platforms, newsletters, and podcasts. Generate " +
    "listing content and ad creatives via LLM. Track spend including " +
    "LLM generation costs. Run GEO audits to optimize for AI discoverability.",
  useWhen: [
    "You need to check which channels Eloquent is listed on and their status.",
    "You need to generate ad copy or listing content for a specific channel.",
    "You need to see how much has been spent across channels and what ROI looks like.",
    "You need to run a GEO audit on an Eloquent service's web surface.",
    "You need to find stale listings that need content refreshed.",
  ],
  doNotUseWhen: [
    "You need to modify the product itself (use the owning service).",
    "You need to manage API keys or billing (use account).",
    "You need model metadata or inference routing (use models or complete).",
  ],
  inputs: [
    "Channel IDs, listing IDs, campaign IDs.",
    "Creative briefs for LLM generation.",
    "Spend records for reconciliation.",
    "Target URLs for GEO audits.",
  ],
  outputs: [
    "Channel metadata, scores, and tier recommendations.",
    "Listing content and status across all directories and registries.",
    "Campaign performance metrics and spend breakdowns.",
    "GEO audit findings and optimization recommendations.",
  ],
  decisionRule:
    "Choose this service when you need to manage Eloquent's outbound " +
    "distribution, generate marketing content, track ad spend, or " +
    "optimize for AI discoverability.",
  endpoint: "GET /api/channels",
};
```

---

## 13. Web surfaces

Two browser-reachable interfaces, split by path. Both follow the
conventions from sibling services (no build step, no framework, semantic
HTML, accessible, plain ESM + inline CSS).

- **Agent console** at `GET /`: channel inventory, listing status,
  spend summary, stale listing alerts. Spec: `./web-agent.md`.
- **Human dashboard** at `GET /app/`: campaign management, creative
  library, spend analytics with charts, GEO audit results, channel
  scoring table with sortable columns. Spec: `./web-human.md`.

---

## 14. Seed data

The channel registry is seeded from the landscape analysis in §2. Seed
data lives in `lib/ads/seed/channels.yaml` and
`lib/ads/seed/channel_categories.yaml`. The seed endpoint
(`POST /api/admin/seed`) reads these files and upserts into the database.

Seed channels cover all entries from §2.1 through §2.12 — approximately
80-100 channel rows across 12 categories. Each channel row includes:
- Benchmark pricing (where available)
- Audience type classification
- Integration method
- Initial priority tier (from §6.2)
- Editorial notes and caveats

---

## 15. Implementation status

This spec is the target. No implementation exists yet. Build sequence:

1. Database schema (channel_categories, channels, listings, campaigns,
   creatives, spend_entries, utm_configs, geo_audits).
2. Seed data (channel registry YAML from §2 landscape analysis).
3. ServiceModule (`lib/ads/src/service.ts`).
4. Channel and listing CRUD routes.
5. Campaign and creative CRUD routes.
6. Creative generation pipeline (LLM integration via complete).
7. Spend ledger and UTM management.
8. GEO audit pipeline.
9. Dashboard aggregate endpoints.
10. Web surfaces (agent console, human dashboard).
11. Docker/Caddy (`ELOQUENT_SERVICE=ads`, `ads.eloquentanalytics.com`).

---

## 16. References

- `lib/models/spec/SPEC.md` — ServiceModule pattern, database ownership,
  auth pattern.
- `lib/account/spec/SPEC.md` — identity, API keys, bearer resolution.
- `lib/complete/spec/SPEC.md` — completion API (used for creative
  generation).
- `lib/surfaces/src/index.ts` — surfaces library, ServiceProfile type.
- `dev/SERVICE_ACTIVATION.md` — `ServiceModule` contract, three-face
  routing.
- `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md` — agent-facing web design.
- `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` — human-facing web design.
- `db/bootstrap.sql` — schema provisioning, role grants.
