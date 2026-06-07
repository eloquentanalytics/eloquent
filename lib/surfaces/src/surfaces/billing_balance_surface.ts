/**
 * billing_balance_surface
 *
 * Standards implemented:
 *   - RFC 7235 HTTP Authentication
 *     https://www.rfc-editor.org/rfc/rfc7235
 *
 * Artifacts:
 *   GET /api/balance  — Returns the authenticated user's current balance and usage
 *
 * Authentication:
 *   Requires a non-anonymous principal. Returns 401 if the request is
 *   unauthenticated. The reference app always resolves to anonymous principal,
 *   so GET /api/balance returns 401 in the reference environment.
 */

import type { SurfaceRegistration } from "../types.js";

export const billingBalanceSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "billing_balance_surface",
    category: "standard",
    user_types: ["coding_agent", "human"],
    description: "Balance and usage queries — check credit balance and usage before invoking polls",
    user_story:
      "As a thrifty agent, I GET /api/balance before expensive polls so I can branch to funding flows or smaller presets instead of failing mid-task with 402.",
    artifacts: ["GET /api/balance"],
    detection_rule: "GET request to /api/balance with session cookie or API key",
    standard_refs: ["RFC 7235"],
  },
  openapi: {
    "/api/balance": {
      get: {
        operationId: "getBalance",
        summary: "Get account balance",
        description: "Returns the authenticated user's current balance and usage.",
        tags: ["Payment"],
        security: [{ cookieAuth: [] }],
        responses: {
          "200": {
            description: "Balance info",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    balance_cents: { type: "integer", description: "Balance in cents" },
                    balance: { type: "string", description: "Balance formatted as currency string" },
                    usage_cents: { type: "integer", description: "Usage in cents" },
                  },
                  required: ["balance_cents", "balance", "usage_cents"],
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    error: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  mount(router) {
    router.get("/api/balance", (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }

      // Authenticated: return balance data.
      // In the reference environment the principal is always anonymous so this
      // branch is unreachable via the reference app; real hosts swap in their
      // own resolvePrincipal and backend logic here.
      return ctx.json({
        balance_cents: 0,
        balance: "$0.00",
        usage_cents: 0,
      });
    });
  },
};
