import { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { requireAuth } from "../middleware/auth.js";
import { config } from "../config.js";
import { stripe, ensureStripeCustomer } from "../lib/stripe.js";

const checkout = new Hono();

checkout.post("/api/checkout", requireAuth, async (c) => {
  const body = await c.req.json<{ amount_cents?: number }>();
  const amountCents = Math.floor(body.amount_cents ?? 0);

  if (!amountCents || !Number.isInteger(body.amount_cents) || amountCents < 100 || amountCents > 100000) {
    return c.json({ error: "amount_cents must be between 100 and 100000" }, 400);
  }

  const userId = c.get("userId");
  const user = c.get("user");
  const stripeCustomerId = await ensureStripeCustomer(userId, user.email);

  // Compute gross with service fee
  const gross = Math.round(amountCents * (1 + config.SERVICE_FEE_RATE));

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card"],
    mode: "payment",
    customer: stripeCustomerId,
    line_items: [
      {
        price_data: {
          currency: "usd",
          product_data: { name: "Eloquent Credits" },
          unit_amount: gross,
        },
        quantity: 1,
      },
    ],
    metadata: {
      credit_amount_cents: String(amountCents),
      source_app: "ep",
    },
    success_url: `${config.APP_BASE_URL}/pricing?success=true`,
    cancel_url: `${config.APP_BASE_URL}/pricing?canceled=true`,
  });

  return c.json({ url: session.url });
});

registerSurface({
  metadata: {
    pattern_id: "stripe_checkout_surface",
    category: "standard",
    user_types: ["human", "coding_agent"],
    description: "Stripe Checkout credit purchase — authenticated users buy credits via card",
    user_story:
      "As an agent assisting a logged-in human, I POST /api/checkout to obtain a Stripe URL so they can add card-funded credits when balance is low, because fiat top-ups belong in hosted checkout, not in my autonomous loop.",
    artifacts: ["POST /api/checkout"],
    detection_rule: "POST request to /api/checkout with amount_cents in JSON body",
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
  mount(app: Hono) {
    app.route("/", checkout);
  },
});

export { checkout };
