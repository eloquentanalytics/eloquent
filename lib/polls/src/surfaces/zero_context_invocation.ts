import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "zero_context_invocation",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Minimal-input poll endpoint accepting shorthand formats for zero-context invocation",
    user_story:
      "As a low-context agent, I POST /api/poll with just question (supported questions get server-proposed options), or question+options, or a poll string, and get back { question, options, answer, reasoning, cost }.",
    artifacts: ["POST /api/poll"],
    detection_rule: "POST request to /api/poll with shorthand body (q, o, poll string, or question-only)",
  },
  // No openapi — /api/poll is documented by the core OpenAPI spec in openapi.ts
  // No mount — route is owned by src/routes/poll.ts
};
