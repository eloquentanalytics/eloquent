/**
 * tool_execution_service — Declaration-only surface documenting the generic
 * "invoke tool, check balance, record usage" pattern.
 *
 * This surface captures the pattern established by the eloquentpoll poll_service:
 * an authenticated endpoint that gates tool execution behind a balance check,
 * dispatches the tool call to the backend, then meters usage on success.
 *
 * The active routing counterpart is the reference_tool_invocation surface
 * (POST /api/echo, POST /api/complete), which already handles tool dispatch
 * via ctx.dispatch(). This surface exists as a declaration so agents and
 * developers can discover the pattern, understand its contract, and know what
 * to expect from any service implementing it.
 *
 * Standards:
 *   - OpenAPI 3.1
 */

import type { SurfaceRegistration } from "../types.js";

export const toolExecutionServiceSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "tool_execution_service",
    category: "standard",
    user_types: ["coding_agent"],
    description:
      "Authenticated tool-execution service: checks balance, dispatches tool call, records usage",
    user_story:
      "As an authenticated agent, I POST to /api/invoke with a tool name and arguments so I can run backend tools on demand, because the service enforces balance checks and usage metering so I get predictable cost control and auditability.",
    artifacts: ["POST /api/invoke", "GET /api/results/:id"],
    detection_rule:
      "POST request to /api/invoke with JSON body containing tool and args fields",
    standard_refs: ["OpenAPI 3.1"],
  },
  // Declaration-only: no mount(). The reference_tool_invocation surface
  // already handles tool dispatch via POST /api/echo and POST /api/complete.
  // Hosts implementing this pattern wire balance checks and usage metering
  // inside their Backend handlers, keeping the surface layer thin.
};
