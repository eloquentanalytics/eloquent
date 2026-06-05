import type { SurfaceRegistration } from "./types.js";

export const x402DepositSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "x402_deposit_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "x402 USDC deposit — agents pay on-chain via HTTP 402 protocol to fund accounts",
    user_story:
      "As an on-chain agent, I drive the POST /api/deposit 402 handshake with X-Payment so I fund USDC programmatically without Stripe, because my treasury and policy are wallet-native.",
    artifacts: ["POST /api/deposit"],
    detection_rule: "POST request to /api/deposit with amount_usd; 402 response triggers X-Payment flow",
  },
};
