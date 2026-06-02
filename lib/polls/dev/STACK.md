# STACK.md

## Chosen Stack — Quick Reference

| Service | Capabilities | Plan | Cost/mo |
|---|---|---|---|
| [Cloudflare](https://cloudflare.com) | Domain registration, DNS, DDoS, CDN, WAF, R2 storage | Free (+ ~$9/yr per .com) | ~$0.75 ¹ |
| [Render](https://render.com) | Hosting, auto-SSL, CI/CD (git-push deploy), env vars + env groups | Starter | $7 |
| [Neon](https://neon.com) | Postgres database (unlimited projects, usage-based) | Launch (usage-based) | ~$15 ² |
| [Auth0](https://auth0.com) | Authentication, social login (Google/GitHub), multi-app OAuth | Free (25k MAU) | $0 ² |
| [Resend](https://resend.com) | Transactional email sending | Free (3k/mo) | $0 ² |
| [Mailgun](https://mailgun.com) | Inbound email, catch-all routing, agent webhooks | Foundation | $15 |
| [Stripe](https://stripe.com) | Payments, subscriptions, webhooks | Free (% per txn) | $0 fixed |
| [x402](https://docs.x402.org) | HTTP 402 agentic payments (USDC, pay-per-call APIs) | Open standard | Usage only |
| [PostHog](https://posthog.com) | Analytics, custom events, session replay, feature flags | Free (1M events/mo) | $0 ² |
| [Sentry](https://sentry.io) | Error tracking, performance monitoring | Free (5k errors/mo) | $0 ² |
| [Axiom](https://axiom.co) | Log ingestion and querying | Free (500 GB/mo) | $0 ² |
| [BetterStack](https://betterstack.com) | Uptime monitoring, alerting | Free tier | $0 ² |
| [vanilla-cookieconsent](https://github.com/orestbida/cookieconsent) | Cookie consent banner (self-hosted, MIT) | Open source | $0 |
| [OpenRouter](https://openrouter.ai) | LLM inference — unified API across OpenAI, Anthropic, Gemini, Llama, etc. | Pay-per-token | Usage only |

**Minimum production total: ~$23/mo** (Render + Mailgun + domain only; all others on free tiers)
**Full paid stack total: ~$138/mo** (every service upgraded to first paid tier)
**Cost per additional site: ~$0.75/mo** (domain registration only)

¹ Domain registration is the only per-site cost (~$9/yr per `.com`). DNS, CDN, and DDoS are free.
² Free tier is sufficient until significant scale. First paid tier: Auth0 (custom/MAU), Resend (Pro, volume-based), PostHog ($0–$20+), Sentry ($26/mo Team), Axiom ($25/mo), BetterStack ($29/mo).

---

# Section 1: SaaS Primitives

> A flat, lowest-grain inventory of capabilities that third-party services provide.
> Each is a building block ("primitive") that vendors recombine into higher-level products.
> Marked with `*` if the capability is very common in the industry but not needed by this project.

---

## 1. Domain & DNS

| Primitive | Brief description |
|---|---|
| Domain registration | Purchase and own a domain name |
| Domain renewal / auto-renew | Prevent expiration of owned domains |
| WHOIS privacy | Hide registrant contact info from public records |
| DNS record management | Create/update A, CNAME, MX, TXT, NS, SRV records |
| Nameserver delegation | Point a domain to a third-party DNS provider |
| Subdomain wildcards | Route `*.domain.com` with a single DNS rule |
| DNS API / CLI | Manage records programmatically without a dashboard |
| DNS failover / health checks | Automatically reroute traffic if origin goes down |
| Reverse DNS (PTR) | Map an IP address back to a hostname |

---

## 2. SSL / TLS & Security Layer

| Primitive | Brief description |
|---|---|
| Automatic SSL provisioning | Issue Let's Encrypt or equivalent certs on demand |
| Wildcard SSL | Single cert covering all subdomains |
| SSL auto-renewal | Rotate expiring certs without manual steps |
| Custom certificate upload | Bring your own cert from a commercial CA |
| TLS version enforcement | Require minimum TLS 1.2 or 1.3 |
| DDoS protection | Absorb and filter volumetric traffic attacks |
| Web Application Firewall (WAF) | Block OWASP-class malicious HTTP requests |
| Bot protection / CAPTCHA | Detect and block automated scraping or abuse |
| Rate limiting | Throttle requests per IP, user, or API key |
| IP allowlist / blocklist | Permit or deny traffic from specific IP ranges |

---

## 3. Hosting & Compute

| Primitive | Brief description |
|---|---|
| Static site hosting | Serve pre-built HTML/CSS/JS from CDN edge nodes |
| Serverless functions | Execute code on-demand; no server management |
| Edge functions | Run code at CDN PoPs for ultra-low latency |
| Container hosting | Run Docker images with managed infrastructure |
| VPS / bare-metal VM | Full OS-level control over a virtual machine |
| Auto-scaling | Automatically add/remove instances under load |
| Load balancing | Distribute traffic across multiple server instances |
| Preview deployments | Unique HTTPS URLs per branch or pull request |
| Git-triggered deploys | Auto-deploy on push to a configured branch |
| Build pipeline | Compile, lint, test, and bundle before deploy |
| Monorepo support | Deploy multiple apps from one repository |
| Blue/green deployments | Swap live traffic to new release with instant rollback |
| Scheduled / cron jobs | Run server-side tasks on a time schedule |
| Background job queues | Async task execution decoupled from the request cycle |
| WebSocket / real-time server | Persistent connections for live data push |

---

## 4. CDN & Performance

| Primitive | Brief description |
|---|---|
| Global CDN | Cache and serve content from geographically distributed PoPs |
| Cache invalidation | Purge stale content instantly after deploys |
| Image optimization | Auto-resize, compress, and convert image formats on the fly |
| Video transcoding * | Convert uploaded video to streaming-ready formats |
| Brotli / gzip compression | Reduce payload size over the wire |
| HTTP/2 & HTTP/3 | Modern protocol support for multiplexed requests |
| Geolocation routing | Serve content variants by visitor country or region |

---

## 5. Authentication & Identity

| Primitive | Brief description |
|---|---|
| Email + password auth | Classic username/password registration and login |
| Magic link / passwordless | One-click login via emailed or texted token |
| OAuth 2.0 / OIDC social login | Login via Google, GitHub, Apple, Facebook, etc. |
| SAML / SSO (enterprise) * | Federate login with corporate identity providers |
| Multi-factor auth (TOTP) | Authenticator app 6-digit time-based codes |
| Multi-factor auth (SMS) | One-time code sent via text message |
| Multi-factor auth (email OTP) | One-time code sent via email |
| Passkeys / WebAuthn | Biometric or hardware-key-based passwordless login |
| Session management | Persist login state; handle token refresh and expiry |
| JWT issuance and validation | Stateless auth tokens for APIs |
| User profile management | Store and update basic user data |
| Role-based access control (RBAC) | Restrict features or data by user role |
| Attribute-based access control (ABAC) * | Fine-grained policies based on user/resource attributes |
| Organization / team support | Group users under a shared account/workspace |
| Admin user management UI | Dashboard for managing users, blocking, impersonation |
| User audit log | Record of login events, role changes, etc. |
| Account lockout / brute-force protection | Auto-lock after repeated failed attempts |

---

## 6. Database & Storage

| Primitive | Brief description |
|---|---|
| Relational database (SQL) | Structured data with ACID transactions (Postgres, MySQL) |
| Document database (NoSQL) | JSON/schemaless data storage (Mongo, Firestore) |
| Key-value store / cache | In-memory fast reads (Redis, Memcached) |
| Time-series database * | Optimized for append-only metric/event data |
| Vector database | Store and query ML embeddings for semantic search |
| Full-text search index | Keyword and relevance-ranked search over content |
| Object / file storage | Binary blob storage (images, PDFs, uploads) |
| Content-addressed storage | Dedup storage by content hash (IPFS-style) * |
| Connection pooling | Manage limited DB connections from serverless envs |
| Read replicas | Horizontal read scaling via replica databases |
| Point-in-time recovery | Restore DB to any moment within retention window |
| Automated backups | Scheduled snapshots with configurable retention |
| Data encryption at rest | Encrypt stored data with managed keys |

---

## 7. Email

| Primitive | Brief description |
|---|---|
| Transactional email sending | Send individual emails triggered by app events |
| Bulk / marketing email | Send newsletters and campaigns to large lists |
| Email template engine | Render dynamic HTML email layouts |
| Custom sending domain (DKIM/SPF) | Send from `@yourdomain.com` with authentication |
| Inbound email routing | Receive emails and route to webhooks or storage |
| Catch-all mailbox | Receive all `*@domain.com` to one destination |
| Bounce and complaint handling | Process hard bounces and spam reports automatically |
| Delivery tracking (open/click) | Record email open and link click events |
| Unsubscribe management | Honor list-unsubscribe headers and opt-outs |
| Email validation / verification | Check if an address is real before sending |
| SMTP relay | Use service as outgoing mail server via SMTP |
| Email scheduling | Queue messages for future delivery |

---

## 8. SMS & Voice

| Primitive | Brief description |
|---|---|
| SMS sending (outbound) | Deliver text messages to a phone number |
| SMS receiving (inbound) * | Accept replies to a virtual phone number |
| Two-way SMS * | Full conversational SMS threading |
| OTP / verification SMS | Branded one-time code delivery for auth flows |
| Voice calls (outbound) * | Place programmatic phone calls |
| Voice calls (inbound) * | Accept and route incoming calls |
| Voice transcription * | Convert recorded calls to text |
| WhatsApp / RCS messaging * | Rich messaging via chat platforms |

---

## 9. Push Notifications

| Primitive | Brief description |
|---|---|
| Browser push notifications | Web push via Service Worker + push API |
| iOS push (APNs) * | Apple Push Notification service for native apps |
| Android push (FCM) * | Firebase Cloud Messaging for Android/web |
| In-app notifications | Toast/banner alerts rendered inside the UI |
| Notification preferences | Per-user opt-in/opt-out per notification type |
| Notification batching | Throttle and group high-volume notifications |

---

## 10. Payments & Billing

| Primitive | Brief description |
|---|---|
| Card payment processing | Accept Visa, Mastercard, Amex via checkout |
| Digital wallets (Apple/Google Pay) | One-tap payment via saved device credentials |
| Bank transfer / ACH / SEPA * | Direct bank debit for recurring or large payments |
| Buy now, pay later (BNPL) * | Klarna, Afterpay integration for deferred payment |
| Subscription / recurring billing | Charge customers on a defined schedule |
| Free trial management | Controlled trial periods before billing starts |
| Metered / usage-based billing * | Charge based on measured consumption |
| Invoice generation | Create itemized billing documents |
| Tax calculation (sales tax / VAT) | Auto-compute jurisdiction-specific taxes |
| Coupon / discount codes | Apply percentage or fixed discounts |
| Refunds and partial refunds | Reverse a charge fully or partially |
| Dispute / chargeback handling | Respond to card network disputes |
| Payout / disbursement | Transfer collected funds to a bank account |
| Multi-merchant / connected accounts | Separate billing entities per site or tenant |
| Restricted API keys | Scoped credentials per environment or site |
| Payment webhooks | Real-time event push for payment state changes |
| PCI compliance | Tokenized card handling to meet PCI-DSS standard |
| Fraud detection | ML-based signals to block suspicious transactions |
| Payment links | No-code shareable checkout URLs |

---

## 11. Analytics & Tracking

| Primitive | Brief description |
|---|---|
| Page views and sessions | Count visits, unique users, bounce rate |
| Traffic source attribution | Track referral, search, social, direct sources |
| Custom event tracking | Log named user actions (clicked X, completed Y) |
| Conversion funnel analysis | Visualize drop-off through multi-step flows |
| A/B testing / experimentation | Split users into variants and measure outcomes |
| Heatmaps and session recording * | Visualize where users click and scroll |
| Cohort analysis * | Group users by signup date or behavior |
| Real-time dashboard | Live view of current active visitors |
| Data export / warehouse sync * | Push analytics to BigQuery, Snowflake, etc. |
| GDPR-compliant analytics | Cookie-free or consent-gated measurement |

---

## 12. Observability & Monitoring

| Primitive | Brief description |
|---|---|
| Error / exception tracking | Capture stack traces with context and alert |
| Log aggregation | Collect structured logs from all services centrally |
| Log search and retention | Query and filter stored logs |
| Distributed tracing | Visualize request flow across services (OpenTelemetry) |
| Application Performance Monitoring (APM) | Track latency, throughput, and bottlenecks |
| Uptime / health checks | Ping endpoints and alert on downtime |
| Synthetic monitoring * | Scheduled browser test runs against production |
| Infrastructure metrics * | CPU, memory, disk, network graphs for VMs |
| Alerting / on-call routing | Notify via Slack, PagerDuty, email on thresholds |
| Cost / usage monitoring | Track third-party API spend and quotas |

---

## 13. Feature Management & DevOps

| Primitive | Brief description |
|---|---|
| Feature flags | Toggle features on/off per user/env without deploys |
| Progressive rollout | Gradually expose a feature to % of users |
| Environment variable management | Store secrets and config per deployment environment |
| Secrets management vault | Encrypted storage for API keys and credentials |
| CI/CD pipeline | Automated test and deploy on code change |
| Preview / staging environment | Isolated environment per PR or release branch |
| CLI tooling | Command-line access to all service operations |
| API for infrastructure | Programmatically provision and configure resources |
| Infrastructure-as-code (IaC) | Define infrastructure in version-controlled config |
| Webhook ingestion | Receive and route event payloads from third parties |

---

## 14. Content Management & SEO

| Primitive | Brief description |
|---|---|
| Headless CMS | Author and manage structured content via API |
| Rich text / Markdown editing | WYSIWYG or plain-text content editing |
| Media library | Upload, tag, and organize images and files |
| Content versioning and drafts | Save draft states; roll back to prior versions |
| Publishing workflow | Draft → Review → Scheduled → Published states |
| URL redirect management | Map old paths to new ones without code changes |
| Sitemap generation | Auto-produce XML sitemap for search crawlers |
| Open Graph / meta tag management | Control social preview cards and page metadata |
| Robots.txt management | Instruct crawlers which pages to index or skip |

---

## 15. Search

| Primitive | Brief description |
|---|---|
| Full-text search | Keyword matching with relevance ranking |
| Typo tolerance | Return results despite minor spelling errors |
| Faceted / filtered search | Narrow results by category, tag, date, etc. |
| Autocomplete / instant search | Suggestions while user types |
| Geo-aware search * | Return results ranked by proximity to a location |
| Semantic / vector search | Match by meaning, not just keywords (embedding-based) |
| Search analytics | Track top queries, zero-result searches |

---

## 16. AI & Machine Learning

| Primitive | Brief description |
|---|---|
| LLM text generation | Generate or complete text via a language model |
| Embeddings | Convert text to vector representations for search or ML |
| Image generation * | Produce images from text prompts |
| Speech-to-text * | Transcribe audio recordings to text |
| Text-to-speech * | Convert written text to spoken audio |
| Image classification / OCR * | Detect objects or extract text from images |
| Recommendation engine * | Suggest content or products based on behavior |
| Sentiment / entity extraction * | Classify or label text automatically |

---

## 17. Support & Customer Success

| Primitive | Brief description |
|---|---|
| Live chat widget | Real-time in-site chat with support agents or bots |
| Ticketing / helpdesk | Track, assign, and resolve support requests |
| Knowledge base / FAQ | Self-serve documentation portal |
| Chatbot / automated triage * | Bot-first issue routing before human handoff |
| Customer satisfaction (CSAT/NPS) * | Collect ratings and survey scores |
| User feedback widgets | In-app prompts to collect feature requests or bugs |

---

## 18. Legal & Compliance

| Primitive | Brief description |
|---|---|
| Cookie consent / CMP | Obtain and record GDPR/CCPA consent before tracking |
| Privacy policy hosting | Serve versioned, dated privacy documents |
| Terms of service hosting | Serve versioned terms with acceptance tracking |
| Data subject request (DSR) tools | Handle access, deletion, and portability requests |
| Audit logs | Immutable record of user and admin actions |
| Data residency controls * | Ensure data stays within a geographic region |
| HIPAA compliance * | Healthcare data handling guarantees |
| SOC 2 compliance * | Certified security controls for enterprise customers |

---

## 19. Localization & Internationalization

| Primitive | Brief description |
|---|---|
| Translation management | Store and serve UI strings in multiple languages |
| Locale detection | Infer user language from browser or IP |
| Currency display * | Render prices in user's local currency |
| Date/time formatting | Localize timestamps by timezone and locale |
| RTL layout support * | Right-to-left text rendering for Arabic, Hebrew, etc. |

---

## 20. Miscellaneous Utilities

| Primitive | Brief description |
|---|---|
| PDF generation | Server-side PDF creation from HTML/data |
| QR code generation | Encode URLs or data as scannable images |
| URL shortening | Create short, trackable redirect links |
| Geolocation (IP-based) | Identify visitor country/city from IP address |
| Maps / geocoding * | Render maps and convert addresses to coordinates |
| Barcode / label printing * | Generate machine-readable labels |
| Affiliate / referral tracking * | Track and reward referral signups or purchases |
| License key management * | Issue and validate software license keys |
| Appointment / calendar scheduling * | Let users book time slots |
| File format conversion * | Convert between document formats (docx ↔ PDF, etc.) |
# STACK.md — Section 2: Third-Party Provider Landscape

> A curated (not exhaustive) list of providers organized by capability category.
> Each entry notes which primitives from Section 1 it covers, its CLI/API automation posture,
> and any notable trade-offs. Goal: understand the space and overlap before committing.

---

## A. Domain Registration & DNS

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Cloudflare** | Domain registration, DNS records, DNS API, WHOIS privacy, auto-SSL, DDoS, WAF, CDN | `wrangler` + full API | Best-in-class DNS + security in one. Cheapest registration at cost. Domains API limited to account-level ops. |
| **Gandi** | Domain registration, DNS records, DNS API, WHOIS privacy, email forwarding, auto-renewal | `gandi` CLI | Full CLI domain purchase. Strong LLM training data presence. Stable registrar since 1999. |
| **Namecheap** | Domain registration, DNS records, DNS API, WHOIS privacy | `namecheap-cli` (unofficial) | Cheap pricing. API requires manual enable per account; CLI is community-maintained. |
| **AWS Route 53** | DNS records, DNS API, DNS failover, subdomain wildcards | `aws` CLI | Excellent API. Domain registration supported but awkward. Integrates deeply with AWS ecosystem. |
| **Porkbun** | Domain registration, DNS records, WHOIS privacy, auto-renewal | REST API | Very cheap domains. Simple API. Not widely CLi-ified but REST-driven. |
| **domani.run** | Domain registration, DNS records, DNS API | REST API only | Explicitly built for AI-agent automation. No manual portal required beyond account creation. |
| **Google Domains → Squarespace** | Domain registration, DNS records | Dashboard only | Google sold this to Squarespace in 2023. Poor API story. Avoid for automation. |

---

## B. Hosting & Compute

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Vercel** | Static hosting, serverless functions, edge functions, git deploy, preview deploys, auto-SSL, CDN, env vars | `vercel` CLI + full API | Best DX for Next.js. Auto-SSL. Multi-domain easy. Preview URLs per PR. Not cheap at scale. |
| **Netlify** | Static hosting, serverless functions, git deploy, preview deploys, forms, auto-SSL, CDN, DNS management, env vars | `netlify` CLI + full API | First-class forms handling. DNS management included. Good automation story. |
| **Cloudflare Pages / Workers** | Static hosting, edge functions, CDN, auto-SSL, DDoS, WAF, bot protection, DNS, env vars | `wrangler` CLI + full API | Extremely fast edge. Very cheap. Workers Durable Objects for stateful edge logic. |
| **Railway** | Container hosting, Postgres, Redis, MySQL, cron jobs, git deploy, auto-SSL, env vars | `railway` CLI + API | One CLI deploys app + DB together. Great for full-stack. Generous free tier. |
| **Render** | Container hosting, static hosting, Postgres, Redis, cron jobs, git deploy, auto-SSL, CDN, env vars | `render` CLI (limited) + API | Similar to Railway. Good managed DB. Less complete CLI than Railway. |
| **Fly.io** | Container hosting, edge deployment, Postgres, Redis, auto-SSL, env vars | `flyctl` CLI | Deploys containers to multiple regions. Excellent CLI. Suits long-running processes. |
| **AWS (Amplify + Lambda + S3 + CloudFront)** | Static hosting, serverless, CDN, S3 storage, auto-SSL, env vars, CI/CD | `aws` CLI + Amplify CLI | Very powerful. Steeper learning curve. Best for teams already in AWS ecosystem. |
| **Firebase Hosting** | Static hosting, serverless functions (Cloud Functions), CDN, auto-SSL, env vars | `firebase` CLI + API | Tight Google ecosystem. Free tier generous. Auth setup for OAuth still manual per project. |
| **Heroku** | Container hosting, Postgres, Redis, git deploy, auto-SSL | `heroku` CLI + API | Pioneered this space but now expensive. Still has good DX. Owned by Salesforce. |
| **DigitalOcean App Platform** | Container hosting, static hosting, Postgres, Redis, git deploy, auto-SSL | `doctl` CLI + API | Good price/performance. `doctl` is strong. Less ecosystem than AWS. |

---

## C. Database & Storage

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Supabase** | Postgres, auth, file storage, realtime, REST API (auto-generated), connection pooling, backups | `supabase` CLI + Management API | Open-source Firebase alternative. Postgres-first. Ships auth + storage together. Excellent for green-field. |
| **Neon** | Serverless Postgres, connection pooling, branching, point-in-time recovery | `neonctl` CLI + API | Serverless Postgres that scales to zero. Git-like branch-per-PR model. Used by Vercel Postgres under the hood. |
| **Railway** | Postgres, MySQL, Redis, MongoDB, automated backups | `railway` CLI | Spins up a DB alongside your app in same project. Simplest ops story. |
| **PlanetScale** | Serverless MySQL, schema branching, no foreign keys | CLI + API | Schema branching is compelling. Changed pricing model significantly; verify current status. |
| **Turso** | SQLite at edge (libSQL), replication, multi-tenancy | `turso` CLI + API | Best for edge-deployed apps that need DB. Cheap per-tenant model fits multi-site workflows. |
| **MongoDB Atlas** | Document DB, full-text search, vector search, triggers, serverless, backups | `mongocli` + API | Dominant document DB. Includes Atlas Search (Lucene-based). More expensive than Postgres alternatives. |
| **Firebase Firestore** | Document DB, realtime sync, offline support, auth rules integration | `firebase` CLI | Real-time document sync is unique. Rules-based access control. Tightly coupled to Firebase ecosystem. |
| **AWS RDS / Aurora** | Postgres, MySQL, Aurora Serverless, automated backups, read replicas | `aws` CLI | Enterprise-grade. Aurora Serverless v2 scales well. Complex setup. |
| **Cloudflare R2** | Object storage (S3-compatible), no egress fees, CDN delivery | `wrangler` CLI + S3 API | Cheapest object storage. Zero egress cost. Works with any S3 SDK. |
| **AWS S3** | Object storage, versioning, lifecycle policies, CDN via CloudFront | `aws` CLI | Industry standard. Very mature. Egress fees. |
| **Cloudinary** | Image/video upload, CDN, on-the-fly transformation (resize, crop, format) | REST API + SDK | Purpose-built media pipeline. Not just storage — transforms on delivery. |
| **Uploadthing** | File upload (upload endpoint + storage + CDN) | SDK | Simple drop-in file upload for React/Next.js. Minimal config. |

---

## D. Authentication & Identity

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Auth0** | OAuth/social login (Google, Apple, GitHub, Facebook, etc.), email/password, magic link, MFA, RBAC, user management, org/team support, JWT, SAML/SSO, admin UI, per-app isolation | Management API + `auth0` CLI | **Best for multi-site automation.** One-time social provider setup. New apps via API carry all providers. Per-tenant isolation via applications API. |
| **Clerk** | OAuth/social login, email/password, magic link, passkeys, MFA, RBAC, orgs/teams, user management UI, JWT, webhooks | Dashboard API + SDK | Excellent DX and pre-built UI components. Strong B2B org model. Less mature Management API than Auth0 for automation. |
| **Supabase Auth** | OAuth/social login, email/password, magic link, MFA, RBAC, user metadata, JWT, row-level security (RLS) integration | `supabase` CLI + Management API | Open-source. Ships with Postgres. RLS rules tie auth to data access. Manual OAuth credentials per project. |
| **Firebase Auth** | OAuth/social login (Google, Apple, Facebook, GitHub, etc.), email/password, phone, anonymous, MFA, custom tokens | `firebase` CLI | Manual OAuth app registration per Firebase project. Authorized domains managed via Admin SDK. One project can serve multiple domains. |
| **AWS Cognito** | OAuth/social login, email/password, MFA, RBAC, JWT, SAML | `aws` CLI | Powerful but complex configuration. Enterprise-grade. Not known for smooth DX. |
| **Stytch** | Email magic link, OAuth, passkeys, MFA, B2B SSO, fraud signals | REST API + SDK | API-first auth. Strong fraud/bot detection layer. Newer player with modern design. |
| **NextAuth.js / Auth.js** | OAuth, email/password, JWT, session management — self-hosted | N/A (code library) | Open-source, runs in your own app. Full control, zero vendor lock-in. You manage DB and providers. |

---

## E. Email

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Resend** | Transactional email, custom sending domain, templates (React Email), delivery tracking, webhooks | REST API + SDK | Modern developer-first email. React-based templates. Clean API. Growing fast. No inbound support. |
| **Mailgun** | Transactional email, bulk email, inbound routing, catch-all mailbox, custom domain, DKIM/SPF, bounce handling, delivery tracking, SMTP relay | REST API + `mailgun` CLI | Best inbound + catch-all story for agents. Domain-per-email setup via API. Strong choice for automated receipt of emails. |
| **Postmark** | Transactional email only, custom domain, DKIM, bounce handling, delivery tracking, message streams | REST API + SMTP | Best deliverability for transactional. No bulk/marketing. No inbound. Simple pricing. |
| **SendGrid** | Transactional email, bulk/marketing email, templates, custom domain, DKIM/SPF, bounce handling, tracking, unsubscribe management, inbound parse | REST API + CLI | Twilio-owned. Full-featured. Inbound Parse webhook for receiving. Good for combined transactional + marketing. |
| **AWS SES** | Transactional email, bulk email, custom domain, DKIM/SPF, bounce/complaint handling, configuration sets, inbound (via S3/SNS) | `aws` CLI | Cheapest at scale ($0.10/1000 emails). Strong API. Inbound email routed via SNS → Lambda. Requires more plumbing. |
| **Brevo (Sendinblue)** | Transactional email, marketing/bulk email, SMS, templates, custom domain, inbound, automation | REST API | Combined transactional + marketing + SMS in one. Free tier is generous. API is decent. |
| **Twilio SendGrid** | Same as SendGrid above (Twilio owns SendGrid) | — | See SendGrid |

---

## F. SMS & Voice

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Twilio** | SMS (outbound + inbound + 2-way), voice calls, OTP, WhatsApp, email (via SendGrid), push | REST API + `twilio` CLI | Industry standard. Virtually every primitive. Large ecosystem. Pricing adds up. |
| **Vonage (Nexmo)** | SMS, voice, OTP, WhatsApp, email | REST API + SDK | Competitive to Twilio. Less market share. Good international coverage. |
| **Telnyx** | SMS, voice, SIP, fax, numbers | REST API + SDK | Cheaper than Twilio. API-first. Smaller ecosystem. |
| **Plivo** | SMS, voice, OTP | REST API + SDK | Very cheap rates. Minimal ecosystem. |
| **Mailgun** | SMS via partners (limited) | — | Not a primary SMS provider; use Twilio for SMS. |

---

## G. Payments & Billing

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Stripe** | Card processing, digital wallets, ACH/SEPA, subscriptions, invoicing, tax calculation, coupons, refunds, disputes, payouts, multi-merchant (Connect), restricted API keys, webhooks, PCI compliance, fraud (Radar), payment links | REST API + `stripe` CLI | Dominant standard. Stripe Connect = per-site account isolation via API. Tax (Stripe Tax) automated. |
| **Paddle** | Card processing, subscriptions, merchant of record (handles VAT/tax/compliance globally), invoicing, refunds, webhooks | REST API | MoR model: Paddle is the seller of record, handles all tax. Simpler global compliance. Less flexible than Stripe. |
| **Lemon Squeezy** | Card processing, subscriptions, merchant of record, digital product delivery, affiliate management, webhooks | REST API | Simpler than Paddle. Great for indie SaaS / digital products. Smaller scale. |
| **Braintree (PayPal)** | Card processing, PayPal, Venmo, digital wallets, subscriptions, marketplace (multi-party) | REST API + SDK | PayPal-owned. Good marketplace/multi-party support. Less DX polish than Stripe. |
| **Chargebee** | Subscription management, invoicing, dunning, metered billing — sits on top of Stripe/Braintree | REST API | Revenue operations layer. Not a payment processor itself. Adds complex billing workflows. |
| **Lago (open source)** | Metered billing, subscriptions, invoicing — self-hosted or cloud | REST API | Open-source billing engine. Useful for complex usage-based billing. |

---

## H. Analytics & Tracking

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Google Analytics 4 (GA4)** | Page views, sessions, events, funnels, audience segments, traffic attribution | No CLI; API for export | Free. Dominant market share. GDPR concerns in EU. Requires cookie consent banner. |
| **Plausible** | Page views, unique visitors, events, traffic sources, custom events | REST API | Privacy-first (no cookies). GDPR-compliant. Open-source self-host option. Lightweight script. |
| **Fathom** | Page views, events, traffic sources, email reports | REST API | Privacy-first, similar to Plausible. SaaS-only (no self-host). Simple and fast. |
| **PostHog** | Page views, custom events, session recording, funnels, feature flags, A/B testing, user paths, cohorts, heatmaps | REST API + `posthog` CLI (limited) | Open-source. Self-host or cloud. Combines analytics + feature flags + experimentation in one. Excellent all-in-one for product-led growth. |
| **Mixpanel** | Custom events, funnels, retention, cohorts, user profiles, A/B testing | REST API + SDK | Strong product analytics. Event-centric data model. Better than GA for behavioral analysis. |
| **Segment** | Data collection, event routing (→ any destination), user identification, CDP | REST API + SDK | Data pipeline layer. Routes events to GA, Mixpanel, Amplitude, etc. Overkill for single-site but useful at scale. |
| **Amplitude** | Product analytics, funnels, retention, paths, experiment platform | REST API + SDK | Enterprise-tier product analytics. Pricey. |

---

## I. Error Tracking & Observability

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Sentry** | Error/exception tracking, performance monitoring (APM), distributed tracing, session replay, uptime monitoring, alerts | REST API + CLI | Dominant error tracking tool. SDKs for every language/framework. Open-source self-host available. |
| **Datadog** | Logs, metrics, APM, distributed tracing, infrastructure monitoring, synthetic tests, error tracking, uptime | `datadog-ci` CLI + API | Full-stack observability. Expensive but comprehensive. Enterprise-oriented. |
| **LogRocket** | Session replay, error tracking, performance monitoring, user analytics | REST API | Strong session replay + errors combo. Front-end focused. |
| **Highlight.io** | Error tracking, session replay, distributed tracing, logs — open source | REST API + SDK | Open-source alternative to LogRocket/Sentry combo. Self-hostable. Growing community. |
| **BetterStack (Logtail + Uptime)** | Log management, uptime monitoring, incident management, alerting | REST API | Two products: Logtail (logs) + Better Uptime (uptime). Clean UI. Easy setup. |
| **Axiom** | Log aggregation, log search, structured events, dashboards | REST API + CLI | Purpose-built for logs and event data. Very cheap. Fast query engine. Works well alongside Sentry. |

---

## J. Feature Flags & Configuration

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **PostHog** | Feature flags, A/B testing, progressive rollout, multi-variate experiments | REST API + SDK | Included in PostHog platform. Good default choice if already using PostHog analytics. |
| **LaunchDarkly** | Feature flags, targeting, progressive rollout, experiments, approvals | REST API + SDK | Enterprise standard. Expensive. Overkill for solo projects. |
| **Vercel Edge Config / Feature Flags** | Simple key-value feature flags at edge | Vercel API | Zero-latency flag reads. Minimal features. Works only within Vercel. |
| **Growthbook** | Feature flags, A/B testing, stats engine — open source | REST API | Open-source experimentation platform. Self-host or cloud. |

---

## K. Search

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Algolia** | Full-text search, typo tolerance, faceting, autocomplete, geo search, analytics, A/B ranking | REST API + CLI | Fastest hosted search. Excellent DX. Pricier than alternatives at scale. |
| **Meilisearch** | Full-text search, typo tolerance, faceting, filters, multilingual | REST API | Open-source, fast. Self-host or Meilisearch Cloud. Good Algolia alternative. |
| **Typesense** | Full-text search, typo tolerance, faceting, geo search, semantic search | REST API + `typesense-cli` | Open-source with cloud offering. Competitive with Algolia/Meilisearch. |
| **Elasticsearch / OpenSearch** | Full-text, vector, geo, faceting, aggregations, ML features | REST API + CLI | Powerful but complex. AWS OpenSearch = managed version. Overkill for most projects. |
| **Supabase (pgvector)** | Full-text (Postgres FTS), semantic/vector search (pgvector) | Supabase API | Built into Supabase. Good enough for most projects without a separate search service. |

---

## L. Content Management

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Sanity** | Headless CMS, structured content, GROQ query language, real-time, custom schemas, media library, publishing workflow | REST API + `sanity` CLI | Extremely flexible. Schema-as-code. GROQ is powerful. Good open-source story. |
| **Contentful** | Headless CMS, structured content, REST + GraphQL APIs, media library, versioning, localization, publishing workflow | REST API + CLI | Enterprise headless CMS. More opinionated than Sanity. Higher price at scale. |
| **Strapi** | Headless CMS (self-hosted), content types, REST + GraphQL, media library, roles, webhooks | REST API + CLI | Open-source. Full control. Requires a server to run. |
| **Ghost** | Publishing platform (blog/newsletter), members, subscriptions, CMS, REST API | `ghost` CLI + Admin API | Best for content-first sites. Native newsletter + paywall support. Open-source self-host or Ghost(Pro). |

---

## M. Support & Customer Success

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Intercom** | Live chat, chatbot, ticketing, knowledge base, product tours, email campaigns | REST API | Premium all-in-one customer support + engagement. Expensive. |
| **Crisp** | Live chat, shared inbox, chatbot, knowledge base, email, CRM | REST API | Intercom alternative. More affordable. Good free tier. |
| **Zendesk** | Ticketing, knowledge base, live chat, email, reporting | REST API | Enterprise support. Overkill for small sites. |
| **Plain** | Developer-first support (Slack-like, API-native), ticketing, customer timeline | REST API + GraphQL | New, elegant alternative for technical teams. API-first. |

---

## N. Legal & Compliance

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **Termly** | Privacy policy, terms of service, cookie consent banner, GDPR/CCPA compliance, DSAR handling | Dashboard | Auto-generates legal docs. Consent management platform (CMP). Limited API. |
| **Osano** | Cookie consent CMP, GDPR/CCPA, data mapping, DSAR workflow | REST API | More enterprise-oriented CMP. Better API story than Termly. |
| **Iubenda** | Privacy policy, terms, cookie consent, GDPR, CCPA, multi-jurisdiction | Dashboard / Widget | Good for multi-country compliance. Widget-based. |
| **Fern / Docuseal** | Document generation + e-signature | REST API | Useful if you need signed agreements (not typically a site primitive). |

---

## O. AI / LLM Inference

| Provider | Primitives covered | CLI/API | Notes |
|---|---|---|---|
| **OpenAI** | LLM text generation, embeddings, vision, function calling, fine-tuning | REST API | Dominant LLM provider. GPT-4o, o1, etc. Most used in LLM training data. Available via OpenRouter. |
| **Anthropic** | LLM text generation (Claude), vision, function calling | REST API | Strong coding and reasoning. Top-tier safety research. |
| **Google (Gemini / Vertex AI)** | LLM text generation, embeddings, vision, multimodal | REST API + `gcloud` CLI | Google's model suite. Vertex AI = enterprise gateway to all Google models. |
| **Groq** | LLM inference (fast, low-latency) | REST API | Fastest inference for open models (Llama, Mistral). Cheap. Not a model provider. |
| **Replicate** | Image generation, video generation, open-source models | REST API | Run open-source models via API. Pay per run. |
| **Pinecone** | Vector database (embeddings storage + similarity search) | REST API + CLI | Purpose-built vector DB. Used for RAG pipelines. |
| **Weaviate** | Vector database + hybrid search + modules for embedding | REST API | Open-source vector DB. Self-host or cloud. |
# STACK.md — Section 3: Chosen Stack for eloquentcitations.com

> Selecting the fewest, cheapest, most automatable services that fully cover the required
> primitives. Priority order: (1) CLI/API automatable, (2) cheap/free tier first, (3) proven
> longevity, (4) minimizes vendor count.
>
> Design constraint: every new site we spin up must require **zero per-site manual steps**
> beyond running a script. One-time human setup per vendor account is acceptable.

---

## Decision Summary

| Category | Chosen | Runners-up considered | Key reason |
|---|---|---|---|
| Domain Registration | **Cloudflare** | Gandi, domani.run | Registration + DNS + DDoS + CDN + WAF in one account. At-cost pricing. `wrangler` + full REST API. |
| DNS Management | **Cloudflare** (bundled) | AWS Route 53 | Same account as registration. |
| Hosting | **Render** | Railway, Fly.io | Persistent Node.js server — no cold starts, no serverless limits. Auto-SSL. Git-push deploy. REST API. Already have account + litellm-proxy there. |
| Auto-SSL | **Render** (automatic) | — | Render auto-provisions SSL on custom domains. No separate step needed. |
| CDN | **Cloudflare** (already in stack) | — | Cloudflare proxy (`proxied: true` on DNS) provides CDN + caching. No separate CDN needed. |
| Database | **Neon (Postgres)** | Supabase, Railway | Serverless Postgres. **No per-project fee** — usage-based compute + storage only. Free: 100 projects. Paid Launch: ~$15/mo typical. `neonctl` CLI + Management API. Git-branch DB branching. |
| File Storage | **Cloudflare R2** | Supabase Storage | S3-compatible. Zero egress fees. One account covers all sites. API already in stack via Cloudflare. |
| Authentication | **Auth0** | Clerk, Supabase Auth | **Zero per-site manual OAuth work** after initial account setup. Management API creates new apps per site. All social providers carry over automatically. |
| Social Login providers | **Google, GitHub** (via Auth0) | Apple, Facebook | Auth0 handles provider config; adding providers later requires no code change per site. |
| Email (transactional) | **Resend** | Postmark, Mailgun | Modern API, React Email templates, excellent deliverability, simple pricing. Per-domain setup via API. |
| Email (inbound / catch-all) | **Mailgun** | AWS SES + Lambda | Inbound routing + catch-all to webhook is Mailgun's strength. Agents receive email by parsing webhook payload. |
| SMS | **Twilio** | Vonage, Telnyx | Not needed for v1, but when required: industry standard, best CLI, most LLM training data. |
| Payments | **Stripe** (accounts) + **x402** (agentic HTTP 402) | Paddle | Stripe handles human accounts and prepaid balances. x402 lets agents pay per call over HTTP 402 with USDC, no signup required. Stripe stays the system of record; x402 is a parallel rail for callers without an account. |
| Analytics | **PostHog** (consolidated) | Plausible, Fathom | Already in stack for feature flags. Also covers pageviews, custom events, funnels, session replay. One org plan covers all projects. 1M events/mo free. API-creatable projects. Eliminates Plausible as a separate vendor. |
| Error tracking | **Sentry** | Highlight.io | Dominant standard. SDK is one `npm install`. Alerting + performance + replay. Free tier generous. |
| Observability / Logs | **Axiom** | BetterStack Logtail | Cheapest log storage with fast querying. Pairs well with Sentry. |
| Uptime monitoring | **BetterStack Uptime** | Sentry (built-in) | Simple ping monitoring with Slack alerts. Free tier covers multiple sites. |
| Feature flags | **PostHog** (consolidated with analytics) | Vercel Edge Config | Feature flags + analytics + session replay + funnels in one SDK. One org, all sites. See Analytics row. |
| Search | *(none in v1)* | Supabase FTS, Algolia | Postgres full-text search via Supabase sufficient for citations search in v1. Upgrade to Algolia/Typesense if needed. |
| CMS | *(none in v1)* | Sanity, Ghost | No CMS needed; content is user-generated citations. Static marketing copy lives in code. |
| Cookie consent | **vanilla-cookieconsent** (self-hosted) | Osano, Termly | Open-source MIT library. Config lives in the repo. Zero third-party account. Every new site inherits it automatically — no per-site manual setup or per-site fee. |
| Support / chat | *(deferred)* | Crisp | Not needed at launch. Crisp is the upgrade path (generous free tier). |
| AI / LLM inference | **OpenRouter** (citations formatting) | OpenAI direct, Anthropic, Groq | Unified API — one key, swap models (GPT-4o, Claude, Llama, etc.) without code changes. Used server-side for citation parsing/formatting. Key stored in Render env vars. |
| Secrets management | **Render env vars + env groups** | AWS Secrets Manager | Render env vars for deploy-time secrets; env groups shared across services. |
| CI/CD | **Render** (auto-deploy on push) | GitHub Actions | Git-push-to-deploy. Push to main → production. Preview Environments for branches. |
| Cron jobs | **node-cron** (in-process) | Render Cron Jobs | Persistent server means cron runs in the same process. No separate endpoint needed. |
| Preview deploys | **Render Preview Environments** | — | Less polished than Vercel but functional. Optional for API-only service. |
| Log drain | **Axiom SDK** (direct from app) | stdout → Render log stream | Axiom SDK sends structured logs directly. Or log to stdout and use Render's built-in log viewer. |

---

## Chosen Stack — Detailed Rationale

> **New-site automation confirmed.** Every service below has a REST API or official CLI that covers its part of new-site setup. Once your account is created once, every subsequent site can be provisioned entirely without touching a dashboard. Each section below includes the exact API call used per new site, the one-time manual step required only at initial account creation, and an explicit confirmation of the automation method.

### 1. Domain + DNS: Cloudflare

**Why:** One account, one CLI (`wrangler` or REST API), covers: domain registration at cost price, full DNS record management, auto-SSL for any domain added, DDoS protection, WAF, and global CDN — all without a separate hosting bill for the network layer.

**Automation story:**
```bash
# Register a domain
curl -X POST "https://api.cloudflare.com/client/v4/accounts/{id}/registrar/domains/{domain}" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -d '{"auto_renew": true}'

# Add DNS A record
curl -X POST "https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -d '{"type":"A","name":"@","content":"76.76.21.21","proxied":true}'
```

**One-time manual step:** Create Cloudflare account and add payment method.
**✅ New-site automation:** Cloudflare REST API — domain registration, zone creation, and all DNS records fully API-driven via `curl` or `wrangler` CLI.

---

### 2. Hosting: Render

**Why:** Persistent Node.js server — no cold starts, no serverless function limits, no framework lock-in. Render auto-deploys on git push, provides auto-SSL on custom domains, and supports Docker if needed. The LiteLLM proxy already runs on Render, so the team has existing infrastructure and billing there.

**Why NOT Vercel:** The app is an API server + MCP endpoint + static landing page. Vercel's serverless model means: cold starts on every request after idle, 10s default/60s max function timeout (dialai evaluations can take 15-30s with multiple LLM calls), no persistent in-memory state, and framework coupling (Next.js or adapter boilerplate). A persistent server is simpler and more reliable for this workload.

**Framework:** Hono with `@hono/node-server`. Lightweight TypeScript router with middleware support. Landing page served as static HTML.

**Automation story:**
```bash
# Create a new web service via Render API
curl -X POST "https://api.render.com/v1/services" \
  -H "Authorization: Bearer $RENDER_API_KEY" \
  -d '{"type":"web_service","name":"eloquentpoll","runtime":"node",...}'

# Or via render CLI
render services create --name eloquentpoll --type web --runtime node -o json
```

**One-time manual step:** Create Render account (already done).
**Cost:** Starter $7/mo, Standard $25/mo. Free tier available but spins down after inactivity.
**✅ New-site automation:** Render REST API (`/v1/services`) + `render` CLI — service creation, domain attachment, env var injection, and deploy all fully API-driven.

---

### 2a. Cron Jobs: node-cron (in-process)

Since the server is persistent, use `node-cron` (or `cron` npm package) to schedule jobs directly in the process:

```typescript
import cron from "node-cron";
cron.schedule("*/5 * * * *", () => reconcileMeterEvents());
```

No separate HTTP endpoint needed for cron (though keeping one for manual trigger is fine). No `CRON_SECRET` requirement — the job runs in-process, not via external HTTP call.

---

### 3. Database: Neon (Postgres)

**Why:** Serverless Postgres with **no per-project fee** — you pay only for compute (CU-hrs) and storage actually consumed across all projects. Each site gets its own isolated Neon project with its own connection string. New projects are created in seconds via the Management API. Supports git-style DB branching (a separate branch per PR/preview deploy). Projects scale to zero when idle — dormant sites consume no compute. Free tier provides 100 projects with 100 CU-hr and 0.5 GB each. The paid Launch plan (usage-based) runs ~$15/mo for a small production app with intermittent load.

**Why NOT Supabase:** Supabase charges $25/mo **per project** on the paid plan, and the free tier caps at 2 active projects. That's a direct per-site cost, which violates the constraint.

**Automation story (per new site):**
```bash
# Create a new Neon project for this site
curl -X POST "https://console.neon.tech/api/v2/projects" \
  -H "Authorization: Bearer $NEON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"project": {"name": "eloquentcitations", "region_id": "aws-us-east-1"}}'

# Response includes connection_uri — inject directly into Render env vars

# Run schema migrations via CLI
neonctl branches get main --project-id $PROJECT_ID
```

**One-time manual step:** Create Neon account (free tier covers up to 100 projects; upgrade to Launch plan when a site needs sustained production traffic).
**✅ New-site automation:** Neon Management API (`/api/v2/projects`) — project creation and connection string retrieval fully API-driven. `neonctl` CLI available for migrations.

---

### 4. Auth: Auth0

**Why:** The only provider that allows zero per-site OAuth work. One-time setup of Google (and other) social connections. Each new site gets a new Auth0 Application created via the Management API — and all configured social providers are immediately available to it. RBAC, MFA, magic links all configurable via API.

**Automation story (per new site):**
```bash
# Create a new Auth0 application for a new site
curl -X POST "https://$AUTH0_DOMAIN/api/v2/clients" \
  -H "Authorization: Bearer $AUTH0_MGMT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "eloquentcitations.com",
    "app_type": "regular_web",
    "callbacks": ["https://eloquentcitations.com/api/auth/callback"],
    "allowed_logout_urls": ["https://eloquentcitations.com"],
    "web_origins": ["https://eloquentcitations.com"]
  }'
```

**One-time manual step:** Create Auth0 account; configure Google, GitHub (and any other) social connections once in the dashboard. Set up a Machine-to-Machine application to mint long-lived Management API tokens for automation scripts.
**✅ New-site automation:** Auth0 Management API (`/api/v2/clients`) — new application created per site in one API call. All pre-configured social providers are automatically available to it.

---

### 5. Transactional Email: Resend

**Why:** Modern API designed for developers. React Email templates. Clean per-domain setup. Excellent deliverability. No legacy cruft. Generous free tier (3,000 emails/month). DKIM/SPF configured per domain via API.

**Automation story (per new domain):**
```bash
# Add a sending domain
curl -X POST "https://api.resend.com/domains" \
  -H "Authorization: Bearer $RESEND_API_KEY" \
  -d '{"name": "eloquentcitations.com", "region": "us-east-1"}'

# Send an email
curl -X POST "https://api.resend.com/emails" \
  -H "Authorization: Bearer $RESEND_API_KEY" \
  -d '{"from":"noreply@eloquentcitations.com","to":"user@example.com","subject":"...","html":"..."}'
```

**One-time manual step:** Create Resend account.
**✅ New-site automation:** Resend REST API (`/domains`) — domain registration and DKIM/SPF record retrieval fully API-driven. DNS records are then added to Cloudflare via the Cloudflare API in the same script.

---

### 6. Inbound Email (Agent Mailbox): Mailgun

**Why:** Best inbound routing story for agent-driven workflows. Set up a catch-all route for `*@eloquentcitations.com` → POST to a webhook URL. Agent parses the `To:` header to determine which address was contacted. Full domain setup via API.

**Automation story (per new domain):**
```bash
# Add domain to Mailgun
curl -s --user "api:$MAILGUN_API_KEY" \
  -X POST "https://api.mailgun.net/v3/domains" \
  -F name=eloquentcitations.com

# Create catch-all route (one-time per account)
curl -s --user "api:$MAILGUN_API_KEY" \
  -X POST "https://api.mailgun.net/v3/routes" \
  -F priority=0 \
  -F expression="catch_all()" \
  -F action="forward('https://api.eloquentcitations.com/webhooks/email')"
```

**One-time manual step:** Create Mailgun account.
**✅ New-site automation:** Mailgun REST API (`/v3/domains`, `/v3/routes`) — domain registration, MX/TXT record retrieval, and catch-all route creation all API-driven. DNS records fed directly into the Cloudflare API step of the deploy script.

---

### 7. Payments: Stripe (single account, metadata isolation)

**Why:** One Stripe account, one bank account for payouts, all revenue flows centrally. Per-site isolation is handled in code via `metadata.site_id` on every payment intent, customer, and subscription — so reporting and filtering by site is trivial. Per-site webhook endpoints (to route events to the right site's API) are fully creatable via the Stripe API.

**Why NOT Stripe Connect:** Stripe Connect Express/Standard accounts require each sub-account to complete identity and bank verification through a Stripe-hosted onboarding flow — a mandatory human step per connected account. Additionally, restricted API keys (for per-key-per-site isolation) cannot be created programmatically — only via the Stripe dashboard. Neither fits the zero-manual-steps requirement.

**Automation story (per new site):**
```bash
# Register a webhook endpoint scoped to this site (fully API-driven)
curl -X POST "https://api.stripe.com/v1/webhook_endpoints" \
  -u "$STRIPE_SECRET_KEY:" \
  -d url="https://newdomain.com/api/webhooks/stripe" \
  -d "enabled_events[]=payment_intent.succeeded" \
  -d "enabled_events[]=customer.subscription.updated"

# In your app code, tag every payment with the site it came from:
# stripe.paymentIntents.create({ ..., metadata: { site_id: "newdomain.com" } })
```

**One-time manual step:** Create Stripe account, verify bank for payouts, enable Stripe Tax.
**✅ New-site automation:** Stripe REST API (`/v1/webhook_endpoints`) — per-site webhook endpoint registration fully API-driven. No per-site account or KYC required.

---

### 8. Analytics + Feature Flags: PostHog (consolidated)

**Why:** PostHog covers analytics, custom events, funnels, session replay, AND feature flags in a single SDK and one org plan. Eliminates Plausible as a separate vendor. New PostHog projects are fully API-creatable. Free tier is 1M events/mo across all projects. One plan covers all sites.

**Why NOT Plausible:** Plausible's Sites Provisioning API (required to create sites programmatically for new-site automation) is only available on the Business plan ($19/mo). And since PostHog is already in the stack for feature flags and also does all the same analytics work, adding Plausible would be paying for the same thing twice.

**Automation story (per new site):**
```bash
# Create a PostHog project for a new site via API
curl -X POST "https://app.posthog.com/api/projects/" \
  -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "eloquentcitations.com"}'
# Response includes project API key — inject into Render env vars
```

**In-app integration:**
```javascript
posthog.init('phc_...', { api_host: 'https://us.i.posthog.com' })
```

**One-time manual step:** Create PostHog account.
**✅ New-site automation:** PostHog REST API (`/api/projects/`) — project creation and API key retrieval fully API-driven.

---

### 9. Error Tracking: Sentry

**Why:** One `npm install @sentry/nextjs`, one `sentry.init()` call, and errors flow automatically. Projects can be created via the Sentry API. Alerting to Slack. Session replay. Performance tracing.

**Automation story (per new project):**
```bash
# Create a Sentry project via API
curl -X POST "https://sentry.io/api/0/teams/$SENTRY_ORG/$SENTRY_TEAM/projects/" \
  -H "Authorization: Bearer $SENTRY_TOKEN" \
  -d '{"name":"eloquentcitations","platform":"javascript-nextjs"}'
```

**One-time manual step:** Create Sentry account, create a team.
**✅ New-site automation:** Sentry REST API (`/api/0/teams/{org}/{team}/projects/`) — project creation and DSN retrieval fully API-driven.

---

### 10. Logs: Axiom

**Why:** Cheapest log storage with fast querying (APL query language). Datasets can be created per site via API. Direct integration via Axiom SDK — structured logs sent from the app. Alternatively, log to stdout with structured JSON and use Render's built-in log stream. Free tier (500 GB ingest/mo) covers low-volume sites with no configuration beyond initial setup.

**Integration approach:**
```typescript
import { Axiom } from "@axiomhq/js";
const axiom = new Axiom({ token: process.env.AXIOM_TOKEN });
// Log directly from app code
axiom.ingest("eloquentpoll-logs", [{ level: "info", message: "...", ... }]);
```

Or simpler: just log to stdout with structured JSON. Render captures stdout and makes it available in the dashboard + API. Axiom integration can be added later if needed.

**Automation story (per new site):**
```bash
# Create a dataset for this site
curl -X POST "https://api.axiom.co/v2/datasets" \
  -H "Authorization: Bearer $AXIOM_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "eloquentpoll-logs", "description": "Logs for eloquentpoll"}'
```

**One-time manual step:** Create Axiom account.
**✅ New-site automation:** Axiom REST API (`/v2/datasets`) for dataset creation. Log integration via Axiom SDK in app code or stdout → Render log stream.

---

### 11. Uptime Monitoring: BetterStack

**Why:** Simple, reliable external ping monitoring. Monitors are created per URL via REST API. Alerts to Slack/email when a site goes down. Free tier covers multiple monitors. Adding a new monitor per site takes one API call.

**Automation story (per new site):**
```bash
# Create an uptime monitor for a new site
curl -X POST "https://uptime.betterstack.com/api/v2/monitors" \
  -H "Authorization: Bearer $BETTERSTACK_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "monitor_type": "status",
    "url": "https://eloquentcitations.com",
    "name": "eloquentcitations.com",
    "check_frequency": 180,
    "email": true
  }'
```

**One-time manual step:** Create BetterStack account, configure alert notification channels (Slack, email).
**✅ New-site automation:** BetterStack Uptime REST API (`/api/v2/monitors`) — monitor creation fully API-driven.

---

### 12. Cookie Consent: vanilla-cookieconsent

**Why:** MIT-licensed JavaScript library configured entirely in code. The consent banner config, categories, and privacy policy links all live in the repo. Every new site that shares the codebase inherits it automatically — no third-party account, no per-site setup, no API call needed.

**One-time manual step:** None — add the npm package and config once to the repo.
**✅ New-site automation:** No setup required. Ships as part of the codebase. Every deploy already includes it.

---

## Full Automation Script Outline (per new site)

When creating `newdomain.com`, a single deploy script would:

1. **Cloudflare** *(REST API)* — Register domain → create zone → add CNAME record (→ Render service URL)
2. **Neon** *(Management API)* — Create project → retrieve connection string
3. **Neon** *(`neonctl` CLI)* — Run schema migrations against new DB
4. **Auth0** *(Management API)* — Create application → set callback/logout URLs → retrieve client ID + secret
5. **Resend** *(REST API)* — Add sending domain → parse DKIM/SPF records from response → add to Cloudflare DNS
6. **Mailgun** *(REST API)* — Add inbound domain → parse MX/TXT records from response → add to Cloudflare DNS
7. **Stripe** *(REST API)* — Register per-site webhook endpoint → retrieve webhook signing secret
8. **PostHog** *(REST API)* — Create project → retrieve project API key
9. **Sentry** *(REST API)* — Create project → retrieve DSN
10. **Axiom** *(REST API)* — Create dataset for log ingestion
11. **BetterStack** *(REST API)* — Create uptime monitor for the new domain
12. **Render** *(REST API + `render` CLI)* — Create web service → add custom domain → inject all env vars from steps 2–11 → deploy

**Total manual intervention after initial account setup per vendor: zero.**

> Note: Steps 5 and 6 produce DNS records that must be added to Cloudflare before
> Resend/Mailgun will verify the domain. The script should add all DNS records in step 1,
> then poll Resend and Mailgun verification endpoints before proceeding to Render deploy.

---

## Cost Profile

> Pricing sourced directly from each provider's pricing page (verified March 2026).

| Service | Pricing page | Free tier | Paid tier (one plan, all sites) | Monthly subtotal |
|---|---|---|---|---|
| Cloudflare (domain + DNS + R2) | [cloudflare.com/products/registrar](https://www.cloudflare.com/products/registrar/) | Free DNS, CDN, DDoS | ~$9/yr per .com domain; R2 billed by GB used | ~$0.75/mo ¹ |
| Render (hosting) | [render.com/pricing](https://render.com/pricing) | Free tier (spins down after inactivity) | **$7/mo** Starter or **$25/mo** Standard | **$7/mo** |
| Neon (Postgres) | [neon.com/pricing](https://neon.com/pricing) | 100 projects, 100 CU-hr/project, 0.5 GB/project | Usage-based Launch: **~$15/mo typical** (intermittent load, ~1 GB) | **~$15/mo** ² |
| Auth0 (auth) | [auth0.com/pricing](https://auth0.com/pricing) | **25,000 MAU** free across all apps | Custom MAU-based above 25k | **$0** ³ |
| Resend (transactional email) | [resend.com/pricing](https://resend.com/pricing) | 1 domain, 100 emails/day (~3k/mo) | Pro: 10 domains, no daily cap (volume-based) | **$0** ³ |
| Mailgun (inbound email) | [mailgun.com/pricing](https://www.mailgun.com/pricing/) | Flex: 100 emails/day | **$15/mo** Foundation (1k emails/mo included) | **$15/mo** |
| Stripe (payments) | [stripe.com/pricing](https://stripe.com/pricing) | No monthly fee | **2.9% + 30¢** per card transaction | **$0** fixed ⁴ |
| PostHog (analytics + flags) | [posthog.com/pricing](https://posthog.com/pricing) | 1M events/mo | Usage-based above 1M | **$0** ³ |
| Sentry (errors) | [sentry.io/pricing](https://sentry.io/pricing) | 5k errors/mo | **$26/mo** Team | **$0** ³ |
| Axiom (logs) | [axiom.co/pricing](https://axiom.co/pricing) | 500 GB ingest/mo | **$25/mo** | **$0** ³ |
| BetterStack (uptime) | [betterstack.com/pricing](https://betterstack.com/pricing) | Free tier (limited monitors) | **$29/mo** Uptime plan | **$0** ³ |
| vanilla-cookieconsent | [github.com/orestbida/cookieconsent](https://github.com/orestbida/cookieconsent) | Free forever (MIT open source) | N/A | **$0** |

**¹** Domain registration is the only per-site cost. Each new `.com` = ~$9/yr (~$0.75/mo). Everything else is per-account.
**²** Neon free tier covers development and low-traffic production (100 CU-hr/project/mo). Upgrade to Launch (~$15/mo usage-based) once a site sees sustained traffic.
**³** Free tier is sufficient for all but high-growth scenarios. Upgrade costs when applicable: Resend Pro (usage-based), PostHog (usage above 1M events), Sentry Team $26/mo, Axiom $25/mo, BetterStack $29/mo.
**⁴** Stripe has no monthly fee. Revenue-dependent — 2.9% + 30¢ only applies when you're actually processing payments.

---

### Monthly cost summary

| Scenario | Monthly total | Notes |
|---|---|---|
| **Free tiers only** (pre-launch / dev) | **~$0.75/mo** | Only pay domain registration. Every service on its free tier. |
| **Minimum production** (Render + Mailgun required) | **~$23/mo** | Render Starter $7 + Mailgun $15 + domain $0.75. All others on free tiers. |
| **Full paid stack** (all services upgraded) | **~$138/mo** + transaction % | Every service on its first paid tier. See breakdown below. |

#### Full paid stack breakdown
```
Render Starter      $7/mo   (or Standard $25/mo for more compute)
Neon Launch         ~$15/mo
Mailgun Foundation  $15/mo
Resend Pro          ~$20/mo
Sentry Team         $26/mo
Axiom               $25/mo
BetterStack Uptime  $29/mo
Auth0               $0  (25k MAU free — most multi-site operators won't hit this)
PostHog             $0  (1M events/mo free)
Cloudflare          $0  (DNS/CDN free; domain ~$0.75/mo per site)
Stripe              $0  fixed (transaction fee only)
vanilla-cookieconsent $0
─────────────────────────
Total               ~$138/mo fixed + ~$0.75/mo per active domain
                    + 2.9% + 30¢ per payment transaction
                    (or ~$156/mo at Render Standard)
```

**Cost to add site #2, #3, #N: ~$9/yr** (~$0.75/mo) in domain registration only.
All other costs scale by usage volume, not by number of sites.

---

# Section 4: Agentic-Assisted Manual — Social Presence

Some tasks genuinely can't be automated: every major social platform deliberately blocks programmatic account creation as an anti-bot measure. Phone verification, email confirmation, and CAPTCHA steps require a real human to intervene. However, an LLM agent can do 90% of the work and hand off only the blocked step — then pick back up once the human is done.

This section documents:
1. Which social platforms are worth creating a per-site account on
2. How each account creation maps to an Auth0 "Login with X" provider (dual benefit)
3. The **agentic-assisted manual** pattern — where the agent navigates the UI, pauses for the human, then resumes
4. The **SKILL.md** concept — structured per-platform navigation playbooks

---

## 4.1 Platforms — What to Create and Why

Each of these platforms requires a separate account per site. Creating them gives two benefits simultaneously:
**a)** a social presence for the site, and **b)** the ability to offer "Login with [Platform]" to your users via Auth0 (configured once per Auth0 tenant, available to all sites from that point on).

> **Key insight:** Since the stack already includes Mailgun catch-all inbound email + a programmatically-created domain, any platform that only verifies identity via email can be **fully automated** — no human needed. The agent creates an address like `signup-github@newdomain.com`, signs up, calls the Mailgun API to retrieve the verification email, extracts the confirmation link, and navigates to it. Phone-based verification is the only remaining hard gate.

| Platform | Site Presence | Auth0 Login Support | Verification Gate | Automatable? |
|---|---|---|---|---|
| **GitHub** | Organization | ✅ `github` connection | Email only | ✅ **Fully automated** |
| **Discord** | Server | ✅ via generic OAuth2 | Email only | ✅ **Fully automated** |
| **Twitter / X** | @handle for site | ✅ `twitter` connection | Phone (SMS code) | ⚠️ Human gate |
| **Facebook** | Business Page | ✅ `facebook` connection | Phone (SMS code) | ⚠️ Human gate |
| **LinkedIn** | Company Page | ✅ `linkedin` connection | Email (personal acct required first) | ✅ Email step automated; personal account is one-time |
| **TikTok** | Creator account | ✅ `tiktok` connection | Phone (SMS code) | ⚠️ Human gate (optional platform) |

> **Auth0 note:** social connections are configured once at the tenant level (not per-app). Once you configure `github` as a social connection in your Auth0 tenant, every application in that tenant — across all your sites — can offer "Login with GitHub" with zero additional work per site.

---

## 4.2 Email Verification — Fully Automated Flow

Because the stack already provisions new domains and receives inbound email via Mailgun catch-all, email verification steps require zero human interaction. The full automated flow:

```python
# 1. Use a fresh address per platform signup — no mailbox setup required,
#    Mailgun catch-all handles anything @newdomain.com automatically
signup_email = f"signup-github@{domain}"

# 2. Agent signs up on the platform using that address
await agent.fill_signup_form(email=signup_email, username=handle)

# 3. Poll Mailgun API for the verification email (arrives in seconds)
verification_email = await poll_mailgun_inbox(
    domain=domain,
    recipient=signup_email,
    subject_contains="verify",
    timeout_seconds=120,
)

# 4. Extract the verification link from the email body
verification_url = extract_verification_link(verification_email["body-html"])

# 5. Agent navigates to the link — signup complete, no human involved
await browser.navigate(verification_url)
```

```bash
# Mailgun API call to retrieve messages for the signup address
curl -s --user "api:$MAILGUN_API_KEY" \
  "https://api.mailgun.net/v3/$DOMAIN/messages?recipient=$SIGNUP_EMAIL&limit=5"
```

This works because Mailgun stores all inbound messages for the domain and exposes them via API. The agent can poll this endpoint until the expected message arrives and then act on the link.

> **Result:** GitHub org creation, Discord server creation, and LinkedIn (email step) are all **zero-human-time** tasks. Only SMS/phone-verified platforms (Twitter/X, Facebook, TikTok) retain a human gate.

---

## 4.3 The Human-Gate Pattern — Concept

The pattern the user described is real and well-established. It maps directly to **LangGraph's `interrupt()` primitive** combined with **`browser-use`** for browser navigation.

### Key libraries

| Library | Role | Stars |
|---|---|---|
| [`browser-use`](https://github.com/browser-use/browser-use) | LLM-driven browser automation — navigates pages, clicks, fills forms using an LLM planner | ~80k ⭐ |
| [LangGraph `interrupt()`](https://docs.langchain.com/oss/python/langgraph/interrupts) | Suspends graph execution at a human-gate checkpoint, persists state, and resumes after the human responds | LangChain official |
| Cursor MCP browser tools | Browser snapshot + screenshot already wired into this environment | Built-in |

LangGraph's `interrupt()` was confirmed to work exactly as the user described:
- Pauses graph execution at the exact point of the call
- Saves full state via a checkpointer (can resume hours later)
- Returns a `__interrupt__` value to the caller with the reason + any payload (e.g., screenshot URL, instructions)
- Resumes via `Command(resume=...)` once the human signals completion

---

## 4.4 The SKILL.md Concept

A **SKILL.md** file is a structured, plain-language navigation playbook scoped to a single task on a single platform. It tells the agent:
- Where to start (URL)
- What to fill in autonomously
- Which page state triggers a human-gate (CAPTCHA, phone verify, etc.)
- What sound to play and what message to display
- How to detect that the human has completed the gate (screenshot heuristic or explicit signal)
- What to extract at the end (handle, profile URL, credentials to store)

**This pattern does not yet have a canonical registry online**, but the concept is directly expressible using `browser-use` + LangGraph `interrupt()`. The recommended approach is a directory of per-platform files:

```
skills/
  # Fully automated (email verification via Mailgun API — no human needed)
  SKILL_register_github_org.md
  SKILL_register_discord_server.md
  SKILL_register_linkedin_company_page.md

  # Human gate required (SMS/phone verification)
  SKILL_register_twitter.md
  SKILL_register_facebook_page.md
```

---

## 4.5 SKILL_register_twitter.md — Example Playbook

Below is a complete example of what a `SKILL_register_twitter.md` file would contain. The agent reads this as its system prompt / task description before beginning:

```markdown
# SKILL: Register a new Twitter / X account

**Preconditions:**
- Have a new email address ready (e.g., hello@[newdomain.com])
- Have the desired @handle ready (check availability first at x.com)

**Steps (agent-automated):**

1. Navigate to https://x.com/i/flow/signup
2. Click "Create account"
3. Enter the name field: use the site's display name (e.g., "Eloquent Citations")
4. Enter the email address field
5. Select date of birth (use a plausible adult date)
6. Click "Next" through the verification email step

**HUMAN GATE — Phone verification:**
- When the page shows "Verify your phone" or a CAPTCHA challenge, stop.
- Play sound: `afplay /System/Library/Sounds/Ping.aiff` (repeat 3x)
- Display message: "Human input needed: complete phone verification for Twitter signup"
- Take a screenshot every 10 seconds until the "Home" feed is visible
- Do NOT navigate away during this period

**Resuming after human gate:**
- Wait for screenshot to show the home timeline (presence of "What is happening?!" text box)
- Agent resumes

**Steps (agent-automated, post-gate):**

7. Navigate to Settings > Profile
8. Upload the site's profile picture and header image (paths provided as env vars)
9. Add the site bio (provided as env var: TWITTER_BIO)
10. Add the site URL (the new domain)
11. Click Save

**Extraction:**
- Store the @handle and profile URL in the site's .env.local as:
  TWITTER_HANDLE=@[handle]
  TWITTER_PROFILE_URL=https://x.com/[handle]

**Auth0 connection (one-time, if not already configured):**
- If the Auth0 tenant does not yet have a `twitter` social connection, configure it now
  via: https://manage.auth0.com → Authentication → Social → Twitter
- This is a one-time step and applies to all future sites automatically.
```

---

## 4.6 Implementation — Python Skeleton

The following sketch shows how to implement the human-gate pattern using LangGraph `interrupt()` and browser-use:

```python
import asyncio
import subprocess
from langgraph.types import interrupt, Command
from browser_use import Agent, Browser

browser = Browser()

async def register_twitter_node(state: dict):
    """LangGraph node: navigates Twitter signup and gates on phone verification."""
    agent = Agent(
        task=open("skills/SKILL_register_twitter.md").read(),
        browser=browser,
    )

    # Agent navigates the signup flow up to the human gate
    await agent.run(max_steps=20)

    # Agent detects phone verification wall and pauses — we call interrupt()
    # to suspend the graph and notify the human
    _play_sound_alert("Twitter signup needs phone verification")
    
    human_response = interrupt({
        "reason": "phone_verification",
        "platform": "twitter",
        "site": state["domain"],
        "instructions": "Please complete phone verification in the browser, then press Resume.",
        "screenshot": await browser.take_screenshot(),
    })

    # Graph is now suspended. Human completes the step. Graph is resumed with:
    # graph.invoke(Command(resume={"completed": True}), config={"thread_id": ...})
    
    # Agent resumes and finishes the post-gate steps
    await agent.run(max_steps=10)
    return {**state, "twitter_handle": await extract_handle(browser)}


async def poll_for_completion(browser, check_fn, interval_secs=10):
    """Poll screenshot every N seconds until check_fn returns True."""
    while True:
        screenshot = await browser.take_screenshot()
        if check_fn(screenshot):
            return screenshot
        await asyncio.sleep(interval_secs)


def _play_sound_alert(message: str):
    """macOS: play a sound and speak the message aloud."""
    subprocess.run(["afplay", "/System/Library/Sounds/Ping.aiff"])
    subprocess.run(["osascript", "-e", f'say "{message}"'])
```

---

## 4.7 New-site Checklist — Social Presence

```
✅ FULLY AUTOMATED (email verification via Mailgun API):

  [auto] 1. GitHub Org:  SKILL_register_github_org.md
               → agent signs up with signup-github@[domain]
               → polls Mailgun API for verification email, clicks link
               → creates org, stores GITHUB_ORG_URL in .env.local
               → Auth0 `github` connection (one-time across all sites, then skip)

  [auto] 2. Discord:     SKILL_register_discord_server.md
               → agent signs up with signup-discord@[domain]
               → polls Mailgun API, clicks verification link
               → creates server, stores DISCORD_INVITE_URL in .env.local
               → Auth0 discord OAuth2 connection (one-time, then skip)

  [auto] 3. LinkedIn:    SKILL_register_linkedin_company_page.md
               → uses your existing personal LinkedIn account (one-time prerequisite)
               → agent creates the Company Page via browser automation
               → email verifications handled via Mailgun
               → stores LINKEDIN_PAGE_URL in .env.local
               → Auth0 `linkedin` connection (one-time, then skip)

⚠️  HUMAN GATE REQUIRED (SMS / phone verification — no workaround):

  [human] 4. Twitter/X:  SKILL_register_twitter.md
               → agent navigates signup, fills name/email/DOB
               → PAUSES at phone verification → plays sound, polls screenshots
               → human enters SMS code → agent resumes, completes profile
               → stores TWITTER_HANDLE in .env.local
               → Auth0 `twitter` connection (one-time, then skip)

  [human] 5. Facebook:   SKILL_register_facebook_page.md
               → agent creates personal account first (phone gate)
               → PAUSES at phone verification → plays sound, polls screenshots
               → human enters SMS code → agent creates Business Page
               → Instagram Business page created automatically as side effect
               → Auth0 `facebook` connection (one-time, then skip)
```

**Human intervention per new site:** ~15–20 minutes (one SMS for Twitter, one SMS for Facebook — can be done in parallel while automated steps run in background).

**Human intervention after first site:** near zero — Auth0 social connections carry over; only new SMS codes needed if creating fresh accounts for each site (which is optional; many sites can share the same Twitter/Facebook account).

---

## 4.8 Key Constraint — One Auth0 Social Connection Per Tenant

Auth0 social connections are **tenant-level**, not application-level. This means:

- You configure `google-oauth2`, `twitter`, `github`, `facebook`, `linkedin` once in your Auth0 tenant
- Every application (every site) you create in that tenant immediately inherits all social login options
- No per-site API call or manual step is needed for social login after the initial tenant setup

The only thing that is genuinely per-site and requires human time is **creating the site's own account on that platform** (the social presence). The social login feature flows automatically after that.

---

*Section 4 references:*
- *[browser-use GitHub](https://github.com/browser-use/browser-use) — 80k ⭐ LLM browser automation library*
- *[LangGraph Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) — human-in-the-loop `interrupt()` primitive*
- *[Auth0 Social Identity Providers](https://auth0.com/docs/authenticate/identity-providers/social-identity-providers) — full provider list and setup guides*
