/**
 * billing_balance_surface
 *
 * Thin dispatcher. When the principal is authenticated, the surface forwards
 * to the host's `get_balance` tool with an empty args object and renders the
 * handler's result verbatim as `200 application/json`. The library does NOT
 * compute or format the balance — that lives on the host handler (the
 * lib/account adapter merges `specialistId` from `ctx.principal.id` before
 * invoking the underlying balance computation). The surface only declares the
 * routing contract, the OpenAPI shape, and the auth precondition.
 *
 * Authentication remains a surface-level concern: the surface short-circuits
 * with `401 {"error":"Authentication required"}` BEFORE dispatching when the
 * principal is anonymous, because the account-side adapter relies on a
 * non-anonymous principal to identify the caller.
 *
 * Standards implemented:
 *   - RFC 7235 HTTP Authentication
 *     https://www.rfc-editor.org/rfc/rfc7235
 *
 * Artifacts:
 *   GET /api/balance  — dispatch to get_balance; host owns balance computation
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
  tools: ["get_balance"],
  mount(router) {
    router.get("/api/balance", async (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }
      const { result } = await ctx.dispatch({
        tool: "get_balance",
        args: {},
        surface_id: "billing_balance_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return ctx.json(result);
    });
  },
};
