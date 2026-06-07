/**
 * machine_readable_recovery_guidance
 *
 * Standards implemented:
 *   - RFC 9457 Problem Details for HTTP APIs
 *     https://www.rfc-editor.org/rfc/rfc9457
 *
 * Artifacts:
 *   GET /api/errors/catalog  — Error catalog with RFC 9457 Problem Details and recovery actions
 *
 * Each entry in the catalog exposes:
 *   - type:     URI identifying the error class (RFC 9457 §3.1)
 *   - title:    Short human-readable summary (RFC 9457 §3.1)
 *   - status:   HTTP status code (RFC 9457 §3.1)
 *   - detail:   Human-readable explanation (RFC 9457 §3.1)
 *   - recovery: Machine-readable remediation actions an autonomous agent can execute
 */

import type { SurfaceRegistration } from "../types.js";

interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  recovery?: {
    actions: Array<{
      type: string;
      description: string;
      endpoint?: string;
      method?: string;
    }>;
  };
}

const ERROR_CATALOG: Record<string, ProblemDetail> = {
  INSUFFICIENT_BALANCE: {
    type: "https://eloquentsurfaces.dev/errors/insufficient-balance",
    title: "Insufficient Balance",
    status: 402,
    detail: "Your account balance is too low to invoke this tool. Add funds to continue.",
    recovery: {
      actions: [
        { type: "add_funds_stripe", description: "Add funds via Stripe checkout", endpoint: "/api/checkout", method: "POST" },
        { type: "add_funds_crypto", description: "Deposit USDC via x402 protocol", endpoint: "/api/deposit", method: "POST" },
        { type: "check_balance", description: "Check current balance", endpoint: "/api/balance", method: "GET" },
      ],
    },
  },
  AUTH_REQUIRED: {
    type: "https://eloquentsurfaces.dev/errors/auth-required",
    title: "Authentication Required",
    status: 401,
    detail: "This endpoint requires authentication. Provide a Bearer API key or session cookie.",
    recovery: {
      actions: [
        { type: "create_api_key", description: "Create an API key via the dashboard", endpoint: "/api/keys", method: "POST" },
        { type: "login", description: "Log in via the configured auth server", endpoint: "/api/auth/login", method: "GET" },
        { type: "wallet_login", description: "Sign in with Ethereum wallet", endpoint: "/api/wallet/challenge", method: "GET" },
      ],
    },
  },
  VALIDATION_ERROR: {
    type: "https://eloquentsurfaces.dev/errors/validation-error",
    title: "Validation Error",
    status: 400,
    detail: "The request body failed validation.",
    recovery: {
      actions: [
        { type: "check_docs", description: "Review API documentation", endpoint: "/llms.txt", method: "GET" },
        { type: "check_openapi", description: "Fetch OpenAPI specification", endpoint: "/api/openapi.json", method: "GET" },
      ],
    },
  },
  RATE_LIMITED: {
    type: "https://eloquentsurfaces.dev/errors/rate-limited",
    title: "Rate Limited",
    status: 429,
    detail: "Too many requests. Please wait before retrying.",
    recovery: {
      actions: [
        { type: "retry_after", description: "Wait and retry with exponential backoff" },
      ],
    },
  },
  TOOL_FAILED: {
    type: "https://eloquentsurfaces.dev/errors/tool-failed",
    title: "Tool Execution Failed",
    status: 500,
    detail: "The tool invocation encountered an internal error.",
    recovery: {
      actions: [
        { type: "retry", description: "Retry the same request" },
        { type: "check_health", description: "Check service health", endpoint: "/api/surfaces", method: "GET" },
        { type: "check_docs", description: "Review tool documentation", endpoint: "/llms.txt", method: "GET" },
      ],
    },
  },
};

export const machineReadableRecoveryGuidanceSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "machine_readable_recovery_guidance",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "RFC 9457 Problem Details error responses with recovery actions for machine clients",
    user_story:
      "As an autonomous agent handling 401/402/429/500, I read Problem Details and the errors catalog so I know the next concrete action—re-auth, add funds, backoff, or open docs—because unstructured error strings are hard to automate safely.",
    artifacts: ["GET /api/errors/catalog"],
    detection_rule: "Request with Accept: application/problem+json or X-Machine-Client: true header",
    standard_refs: ["RFC 9457"],
  },
  openapi: {
    "/api/errors/catalog": {
      get: {
        operationId: "getErrorCatalog",
        summary: "Error catalog with recovery actions",
        description:
          "Returns all known error codes with RFC 9457 Problem Details format and machine-readable recovery actions.",
        tags: ["Developer Tools"],
        responses: {
          "200": { description: "Error catalog", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router) {
    router.get("/api/errors/catalog", (ctx) => {
      return ctx.json({
        errors: Object.entries(ERROR_CATALOG).map(([code, detail]) => ({
          code,
          ...detail,
        })),
      });
    });
  },
};
