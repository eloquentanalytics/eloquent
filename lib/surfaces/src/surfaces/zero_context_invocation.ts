/**
 * zero_context_invocation — Declaration-only surface for POST /api/invoke
 * without auth or session context.
 *
 * This surface documents the pattern for minimal-input tool invocation:
 * an unauthenticated agent or caller POSTs to /api/invoke with only the
 * required fields (tool name plus arguments) and receives a structured
 * result. No session cookie, no bearer token, no prior discovery step is
 * required — the caller can invoke in a single round-trip.
 *
 * Implementing this pattern fully requires backend persistence decisions
 * (where to store anonymous invocation results, how to mint result URLs,
 * rate-limiting strategy for anonymous callers) that are left to the host
 * application. This registration is therefore metadata-only: it documents
 * the surface contract and provides detection/routing hints without
 * mounting a route.
 *
 * Ported from eloquentpoll src/surfaces/zero_context_invocation.ts.
 * Generalised from /api/poll to /api/invoke; heavy poll-specific deps
 * (registry mock, DB, auth helpers, E2E_TEST_MODE) are stripped.
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import type { SurfaceRegistration } from "../types.js";

export const zeroContextInvocationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "zero_context_invocation",
    category: "speculative",
    user_types: ["coding_agent"],
    description:
      "Minimal-input invocation endpoint accepting shorthand formats for zero-context tool invocation without auth or session",
    user_story:
      "As a low-context agent, I POST /api/invoke with just a tool name and arguments — no auth, no prior session — and get back a structured result with an invocation_id and result_url in a single round-trip.",
    artifacts: ["POST /api/invoke"],
    detection_rule:
      "POST request to /api/invoke with shorthand body (tool + args, or bare question+options) and no Authorization header or session cookie",
  },
  // No openapi — the host application owns the /api/invoke route and its
  // OpenAPI spec. This surface documents the detection/routing pattern only.
  // No mount — implementing zero-context invocation requires backend
  // persistence decisions (anonymous result storage, result URL minting,
  // rate-limiting) that are left to the host application.
};
