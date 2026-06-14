import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { config } from "../config.js";
import { emitSurfaceEvent, generateRequestId, computeVisitorFingerprint, classifyUserAgent } from "../lib/surface-events.js";
import { getClientIp } from "../middleware/rate-limit.js";
import { getAuth } from "eloquentsurfaces/auth";

export const markdownNegotiationSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "markdown_negotiation_surface",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Content negotiation for Accept: text/markdown returning markdown versions of HTML pages",
    user_story:
      "As an agent fetching pages with Accept: text/markdown, I receive clean markdown instead of HTML so I can parse content more easily without DOM processing, because markdown is the native format for LLM consumption.",
    artifacts: ["Markdown response for Accept: text/markdown"],
    detection_rule: "Request with Accept: text/markdown header receives text/markdown response",
    standard_refs: ["Cloudflare Markdown for Agents"],
  },
  mount(app: Hono) {
    // Middleware to detect Accept: text/markdown and return markdown
    app.use("*", async (c, next) => {
      const start = Date.now();
      const accept = c.req.header("Accept") || "";
      const path = c.req.path;

      // Only process for HTML pages, not API endpoints
      if (!accept.includes("text/markdown") || path.startsWith("/api/") || path.startsWith("/.well-known/")) {
        return next();
      }

      const requestId = c.get("requestId") || generateRequestId();
      c.set("requestId", requestId);

      // Generate markdown content based on route
      let markdown = "";
      const baseUrl = config.APP_BASE_URL;

      if (path === "/") {
        markdown = `# Eloquent Poll

Multi-model consensus polling service. Run polls where 50-100+ AI models vote on your question.

## Quick Start

### For AI Agents (MCP)
\`\`\`
POST ${baseUrl}/api/mcp
Authorization: Bearer <api_key>
\`\`\`

Tools: poll_question, get_poll_result, get_balance

### For Developers (REST API)
\`\`\`
POST ${baseUrl}/api/poll
Authorization: Bearer <api_key>
Content-Type: application/json

{
  "question": "Should we use PostgreSQL or MongoDB?",
  "options": ["PostgreSQL", "MongoDB"]
}
\`\`\`

## Documentation

- [API Docs](${baseUrl}/api/docs)
- [OpenAPI Spec](${baseUrl}/api/openapi.json)
- [LLM Documentation](${baseUrl}/llms.txt)
- [Agent Discovery](${baseUrl}/.well-known/ai-plugin.json)

## Pricing

Usage-based: $0.01-0.50 per poll. Pay only for models actually invoked.

[View Pricing](${baseUrl}/pricing)
`;
      } else if (path === "/pricing") {
        markdown = `# Pricing

## Usage-Based Model

- **Per Poll**: $0.01-0.50 depending on preset and early termination
- **No Monthly Fees**: Pay only for what you use
- **Early Termination**: Automatic cost savings when consensus is reached

## Presets

- **Broad**: 50-100+ models (~$0.30-0.50)
- **Fast**: 30-50 models (~$0.15-0.30)
- **Strong**: 20-40 frontier models (~$0.10-0.25)

## Add Funds

Use Stripe to add credits to your account.

[Dashboard](${baseUrl}/dashboard)
`;
      } else if (path === "/surfaces") {
        markdown = `# Interaction Surfaces

Eloquent Poll exposes multiple interaction surfaces for different agent types and use cases.

## Discovery Endpoints

- **/.well-known/ai-plugin.json** - OpenAI plugin manifest
- **/.well-known/agent.json** - Google A2A agent card
- **/.well-known/api-catalog** - RFC 9727 API catalog
- **/llms.txt** - LLM-optimized documentation

## API Interfaces

- **REST API** - ${baseUrl}/api/poll
- **MCP Server** - ${baseUrl}/api/mcp
- **OpenAPI Spec** - ${baseUrl}/api/openapi.json

[View All Surfaces](${baseUrl}/api/surfaces)
`;
      } else {
        // For unknown routes, pass through to normal handler
        return next();
      }

      // Emit surface activation event
      const ua = c.req.header("user-agent") || "";
      const classified = classifyUserAgent(ua);
      const ip = getClientIp(c);

      emitSurfaceEvent({
        timestamp: new Date().toISOString(),
        event: "surface_activation",
        request_id: requestId,
        surface_id: "markdown_negotiation_surface",
        surface_category: "speculative",
        method: c.req.method,
        path: c.req.path,
        status: 200,
        latency_ms: Date.now() - start,
        client_ip: ip,
        client_type: classified.type,
        client_pattern: classified.matched_pattern,
        user_agent: ua,
        user_id: getAuth(c)?.specialistId ?? undefined,
        visitor_fingerprint: computeVisitorFingerprint(ip, ua),
      });

      return new Response(markdown, {
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    });
  },
};