/**
 * stripe_checkout_surface
 *
 * Standards implemented:
 *   - Stripe Checkout Sessions API
 *     https://stripe.com/docs/api/checkout/sessions
 *
 * Artifacts:
 *   POST /api/checkout  — Create a Stripe Checkout session for credit purchase
 *
 * Requires an authenticated principal (kind !== "anonymous"). Returns the
 * hosted Stripe URL so the caller can redirect the user to complete payment.
 * The surface itself is stateless — it does not create a Stripe session;
 * implementations are expected to handle the Stripe API call in a backend
 * handler or override. Here the surface declares the contract and wires the
 * auth guard so agents know they must be logged in before calling.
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
  mount(router) {
    router.post("/api/checkout", async (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }

      const body = await ctx.jsonBody<{ amount_cents?: number }>();
      const amountCents = Math.floor(body.amount_cents ?? 0);

      if (!amountCents || !Number.isInteger(body.amount_cents) || amountCents < 100 || amountCents > 100000) {
        return ctx.json({ error: "amount_cents must be between 100 and 100000" }, 400);
      }

      // Implementations should override this handler via the backend to call
      // Stripe and return { url }. This stub returns a placeholder to satisfy
      // the contract in environments where Stripe is not configured.
      return ctx.json({ url: null }, 501);
    });
  },
};
