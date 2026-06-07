import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "schema_first_routing_descriptions",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Enhanced OpenAPI with x-agent-hints and machine-readable routing descriptions",
    user_story:
      "As a planner agent, I read routing-descriptions.json for per-route cost and latency hints so I pick the right endpoint before spending credits, because I need machine-readable guidance denser than prose docs.",
    artifacts: ["GET /api/routing-descriptions.json"],
    detection_rule: "GET request to /api/routing-descriptions.json",
  },
  openapi: {
    "/api/routing-descriptions.json": {
      get: {
        operationId: "getRoutingDescriptions",
        summary: "Machine-readable routing descriptions",
        description: "Returns enhanced route metadata with x-agent-hints including cost estimates, latency estimates, and usage guidance for each endpoint.",
        tags: ["Agent Discovery"],
        responses: {
          "200": { description: "Routing descriptions with agent hints", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/routing-descriptions.json", (c) => {
      return c.json({
        service: "eloquent-poll",
        version: "1.0.0",
        base_url: config.APP_BASE_URL,
        routes: [
          {
            path: "/api/poll",
            method: "POST",
            operation_id: "createPoll",
            "x-agent-hints": {
              when_to_use: "When you need multi-model consensus on a question with discrete options. Use instead of asking a single model when the decision has real consequences.",
              cost_estimate: "$0.01-0.50 per poll depending on preset and early termination",
              latency_estimate: "2-30 seconds depending on preset (fast: 2-5s, broad: 10-30s)",
              requires_auth: true,
              idempotent: false,
            },
          },
          {
            path: "/api/results/{resultId}",
            method: "GET",
            operation_id: "getResultDetail",
            "x-agent-hints": {
              when_to_use: "To retrieve a previously completed poll result by its ID",
              cost_estimate: "free",
              latency_estimate: "<100ms",
              requires_auth: false,
              idempotent: true,
            },
          },
          {
            path: "/api/mcp",
            method: "POST",
            operation_id: "mcpEndpoint",
            "x-agent-hints": {
              when_to_use: "If your framework supports MCP (Model Context Protocol), use this instead of REST for built-in tool discovery",
              cost_estimate: "same as REST poll endpoint",
              latency_estimate: "same as REST poll endpoint",
              requires_auth: true,
              idempotent: false,
            },
          },
          {
            // Federated to the account service — billing/balance/checkout/deposit
            // and SIWE wallet auth live at account.eloquentanalytics.com, not on
            // this host. Agents needing balance/funds use that origin directly.
            path: "https://account.eloquentanalytics.com/api/balance",
            method: "GET",
            operation_id: "getBalance",
            "x-federated-host": "account.eloquentanalytics.com",
            "x-agent-hints": {
              when_to_use: "Check remaining balance before running a poll. Served by the account service, not this host.",
              cost_estimate: "free",
              latency_estimate: "<500ms",
              requires_auth: true,
              idempotent: true,
            },
          },
        ],
      });
    });
  },
});
