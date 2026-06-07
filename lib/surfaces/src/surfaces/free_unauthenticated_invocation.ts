/**
 * free_unauthenticated_invocation — Anonymous users can invoke free-tier tools
 * without any authentication credentials.
 *
 * An unauthenticated agent POSTs to the invocation endpoint without an
 * Authorization header. The platform detects the missing credential, routes
 * the request through the free-tier path, enforces tighter input limits
 * (question: 1000 chars, options: 50 chars, max 5 options), and restricts
 * model selection to open-weight :free variants. Cost is always zero; the
 * response includes an invocation_id and a result_url for later retrieval.
 *
 * Backend persistence decisions (anonymous user record, result storage) are
 * host-application responsibilities — this surface is declaration-only and
 * documents the pattern without mounting a route.
 *
 * Ported from eloquentpoll src/surfaces/free_unauthenticated_quick_poll.ts.
 * Generalised from poll-specific terminology (poll_id, runPoll, theme) to
 * generic invocation terminology (invocation_id, tool dispatch, free tier).
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import type { SurfaceRegistration } from "../types.js";

export const freeUnauthenticatedInvocationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "free_unauthenticated_invocation",
    category: "speculative",
    user_types: ["coding_agent"],
    description:
      "Anonymous agents invoke free-tier tools without authentication using open-weight models with tighter input limits",
    user_story:
      "As an unauthenticated agent, I POST /api/invoke without credentials and get a free-tier tool result using open-weight models, tighter validation limits (question: 1000 chars, options: 50 chars, max 5 options), and zero cost, so I can evaluate the service before creating an account.",
    artifacts: ["POST /api/invoke (unauthenticated)"],
    detection_rule: "POST /api/invoke without Authorization header",
  },
  openapi: {
    "/api/invoke (free)": {
      post: {
        operationId: "invokeFree",
        summary: "Free invocation (no auth)",
        description:
          "Unauthenticated tool invocation using free open-weight models. Accepts question/options in shorthand formats but with tighter limits (question: 1000 chars, options: 50 chars, max 5 options). Cost is always 0. The free tier is detected automatically when no Authorization header is present.",
        tags: ["Invocation"],
        security: [],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  question: {
                    type: "string",
                    description: "Question text (max 1000 chars)",
                  },
                  options: {
                    type: "array",
                    items: { type: "string" },
                    description: "Answer choices (2–5, max 50 chars each)",
                  },
                  q: {
                    type: "string",
                    description: "Alias for question",
                  },
                  o: {
                    type: "array",
                    items: { type: "string" },
                    description: "Alias for options",
                  },
                  poll: {
                    type: "string",
                    description:
                      "Combined shorthand format: 'Question? [Option A, Option B]'",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Free invocation result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: {
                      type: "array",
                      items: { type: "string" },
                    },
                    answer: { type: "string", nullable: true },
                    reasoning: { type: "string" },
                    cost: {
                      type: "number",
                      description: "Always 0 for free invocations",
                    },
                    invocation_id: {
                      type: "string",
                      description: "Result identifier (e.g. EP-2026-04-10-abc123)",
                    },
                    result_url: {
                      type: "string",
                      description: "URL to fetch the full result",
                    },
                  },
                },
              },
            },
          },
          "400": { description: "Validation error — input exceeds free-tier limits or is malformed" },
          "429": { description: "Rate limit exceeded for the anonymous free tier" },
        },
      },
    },
  },
  // No mount — route ownership and anonymous-user persistence are host-application
  // responsibilities. The host's zero_context_invocation surface delegates here
  // when no userId is present on the request context.
};
