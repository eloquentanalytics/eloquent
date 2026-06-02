import { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { requireAuth } from "../middleware/auth.js";
import { config } from "../config.js";
import { db, users } from "../db.js";
import { eq } from "drizzle-orm";
import { getEffectiveBalance } from "../lib/stripe.js";

const FAKE_BALANCE_CENTS = 5000; // $50.00 for test mode

const balance = new Hono();

balance.get("/api/balance", requireAuth, async (c) => {
  const userId = c.get("userId");

  // In test mode, return fake balance
  if (config.E2E_TEST_MODE) {
    return c.json({
      balance_cents: FAKE_BALANCE_CENTS,
      balance: `$${(FAKE_BALANCE_CENTS / 100).toFixed(2)}`,
      usage_cents: 0,
    });
  }

  const [user] = await db
    .select({ stripeCustomerId: users.stripeCustomerId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user?.stripeCustomerId) {
    return c.json({
      balance_cents: 0,
      balance: "$0.00",
      usage_cents: 0,
    });
  }

  const { balance_cents, usage_cents } = await getEffectiveBalance(user.stripeCustomerId);

  return c.json({
    balance_cents,
    balance: `$${(balance_cents / 100).toFixed(2)}`,
    usage_cents,
  });
});

registerSurface({
  metadata: {
    pattern_id: "billing_balance_surface",
    category: "standard",
    user_types: ["coding_agent", "human"],
    description: "Balance and usage queries — check credit balance and usage before invoking polls",
    user_story:
      "As a thrifty agent, I GET /api/balance before expensive polls so I can branch to funding flows or smaller presets instead of failing mid-task with 402.",
    artifacts: ["GET /api/balance"],
    detection_rule: "GET request to /api/balance with session cookie or API key",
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
                schema: { $ref: "#/components/schemas/Balance" },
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
    app.route("/", balance);
  },
});

export { balance };
