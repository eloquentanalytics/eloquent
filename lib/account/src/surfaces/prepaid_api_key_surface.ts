import type { SurfaceRegistration } from "./types.js";

export const prepaidApiKeySurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "prepaid_api_key_surface",
    category: "speculative",
    user_types: ["human", "coding_agent"],
    description: "Pre-funded API keys for zero-friction agent onboarding — agents start with a key that already has credits",
    user_story:
      "As a provisioning agent or admin, I will issue API keys that already carry a balance so downstream agents can poll immediately without a separate funding flow, because orgs want zero-touch onboarding (planned).",
    artifacts: ["planned"],
    detection_rule: "Not yet implemented: will allow issuing API keys with pre-loaded credit balances",
  },
};
