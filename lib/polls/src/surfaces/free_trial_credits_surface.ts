import { registerSurface } from "./registry.js";

// Implementation: src/routes/auth.ts — new-user branch of Auth0 callback
// grants $1.00 (100 cents) via ensureStripeCustomer + createCreditGrant("promotional")
registerSurface({
  metadata: {
    pattern_id: "free_trial_credits_surface",
    category: "standard",
    user_types: ["human", "coding_agent", "browser_agent"],
    description: "New users receive $1.00 in free credits on first sign-up — no payment method required to start",
    user_story:
      "As a newly signed-in agent user, I receive $1.00 in starter credits on first account creation so I can exercise the API before configuring Stripe or on-chain deposits, because I need a safe try-before-pay path.",
    artifacts: ["automatic on user creation"],
    detection_rule: "Implicit: triggered during Auth0 callback for new users",
  },
});
