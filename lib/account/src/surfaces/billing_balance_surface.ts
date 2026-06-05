import type { SurfaceRegistration } from "./types.js";

export const billingBalanceSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "billing_balance_surface",
    category: "standard",
    user_types: ["coding_agent", "human"],
    description: "Balance and usage queries — check credit balance and usage before invoking polls",
    user_story:
      "As a thrifty agent, I GET /api/billing/balance/:id before expensive polls so I can branch to funding flows or smaller presets instead of failing mid-task with 402.",
    artifacts: ["GET /api/billing/balance/:id"],
    detection_rule: "GET request to /api/billing/balance/:id with API key",
  },
};
