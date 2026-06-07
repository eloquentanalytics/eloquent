/**
 * stripe_checkout_surface
 *
 * Thin dispatcher. When the principal is authenticated, the surface forwards
 * the JSON request body to the host's `create_checkout_session` tool and
 * renders the handler's result verbatim as `200 application/json`. The library
 * does NOT validate `amount_cents`, call Stripe, or create a session — those
 * responsibilities live on the host handler (the lib/account adapter merges
 * `specialistId` from `ctx.principal.id` before invoking the underlying Stripe
 * session creation). The surface only declares the routing contract, the
 * OpenAPI shape, and the auth precondition.
 *
 * Authentication remains a surface-level concern: the surface short-circuits
 * with `401 {"error":"Authentication required"}` BEFORE dispatching when the
 * principal is anonymous, because the account-side adapter relies on a
 * non-anonymous principal to identify the caller.
 *
 * Body validation (range checks on `amount_cents`, etc.) belongs to the
 * handler — the surface dispatches whatever JSON arrived so the handler can
 * choose its error shape and status code.
 *
 * Standards implemented:
 *   - Stripe Checkout Sessions API
 *     https://stripe.com/docs/api/checkout/sessions
 *
 * Artifacts:
 *   POST /api/checkout  — dispatch to create_checkout_session; host owns Stripe
 */

import type { SurfaceRegistration } from "../types.js";

export const stripeCheckoutSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "stripe_checkout_surface",
    category: "standard",
    user_types: ["human", "coding_agent"],
    description: "Stripe Checkout credit purchase — authenticated users buy credits via card",
    user_story:
      "As an agent assisting a logged-in human, I POST /api/checkout to obtain a Stripe URL so they can add card-funded credits when balance is low, because fiat top-ups belong in hosted checkout, not in my autonomous loop.",
    artifacts: ["POST /api/checkout"],
    detection_rule: "POST request to /api/checkout with amount_cents in JSON body",
    standard_refs: ["Stripe Checkout"],
  },
  openapi: {
    "/api/checkout": {
      post: {
        operationId: "createCheckout",
        summary: "Create a checkout session",
        description: "Creates a Stripe checkout session to add funds to the user's account.",
        tags: ["Payment"],
        security: [{ cookieAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["amount_cents"],
                properties: {
                  amount_cents: {
                    type: "integer",
                    minimum: 100,
                    maximum: 100000,
                    description: "Amount in cents to add (100 = $1.00)",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Checkout session created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    url: { type: "string", format: "uri", description: "Stripe checkout URL" },
                  },
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
  },
  tools: ["create_checkout_session"],
  mount(router) {
    router.post("/api/checkout", async (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const { result } = await ctx.dispatch({
        tool: "create_checkout_session",
        args: body,
        surface_id: "stripe_checkout_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return ctx.json(result);
    });
  },
};
