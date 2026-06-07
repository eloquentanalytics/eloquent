import type { Hono } from "hono";
import { registerSurface } from "./registry.js";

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
    type: "https://eloquentpoll.com/errors/insufficient-balance",
    title: "Insufficient Balance",
    status: 402,
    detail: "Your account balance is too low to run this poll. Add funds to continue via the account service.",
    recovery: {
      actions: [
        // Billing endpoints are federated to the account service.
        { type: "add_funds_stripe", description: "Add funds via Stripe checkout", endpoint: "https://account.eloquentanalytics.com/api/checkout", method: "POST" },
        { type: "add_funds_crypto", description: "Deposit USDC via x402 protocol", endpoint: "https://account.eloquentanalytics.com/api/deposit", method: "POST" },
        { type: "check_balance", description: "Check current balance", endpoint: "https://account.eloquentanalytics.com/api/balance", method: "GET" },
      ],
    },
  },
  AUTH_REQUIRED: {
    type: "https://eloquentpoll.com/errors/auth-required",
    title: "Authentication Required",
    status: 401,
    detail: "This endpoint requires authentication. Provide a Bearer API key or session cookie.",
    recovery: {
      actions: [
        { type: "create_api_key", description: "Create an API key via the dashboard", endpoint: "/api/keys", method: "POST" },
        { type: "login", description: "Log in via Auth0", endpoint: "/api/auth/login", method: "GET" },
        // SIWE wallet sign-in is federated to the account service.
        { type: "wallet_login", description: "Sign in with Ethereum wallet", endpoint: "https://account.eloquentanalytics.com/api/wallet/challenge", method: "GET" },
      ],
    },
  },
  VALIDATION_ERROR: {
    type: "https://eloquentpoll.com/errors/validation-error",
    title: "Validation Error",
    status: 400,
    detail: "The request body failed validation.",
    recovery: {
      actions: [
        { type: "check_docs", description: "Review API documentation", endpoint: "/api/docs", method: "GET" },
        { type: "check_openapi", description: "Fetch OpenAPI specification", endpoint: "/api/openapi.json", method: "GET" },
      ],
    },
  },
  RATE_LIMITED: {
    type: "https://eloquentpoll.com/errors/rate-limited",
    title: "Rate Limited",
    status: 429,
    detail: "Too many requests. Please wait before retrying.",
    recovery: {
      actions: [
        { type: "retry_after", description: "Wait and retry with exponential backoff" },
      ],
    },
  },
  POLL_FAILED: {
    type: "https://eloquentpoll.com/errors/poll-failed",
    title: "Poll Execution Failed",
    status: 500,
    detail: "The poll execution encountered an internal error.",
    recovery: {
      actions: [
        { type: "retry", description: "Retry the same request" },
        { type: "reduce_preset", description: "Try with preset='fast' for fewer models" },
        { type: "check_health", description: "Check service health", endpoint: "/api/health", method: "GET" },
      ],
    },
  },
};

registerSurface({
  metadata: {
    pattern_id: "machine_readable_recovery_guidance",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "RFC 9457 Problem Details error responses with recovery actions for machine clients",
    user_story:
      "As an autonomous agent handling 401/402/429/500, I read Problem Details and the errors catalog so I know the next concrete action—re-auth, add funds, backoff, or open docs—because unstructured error strings are hard to automate safely.",
    artifacts: ["GET /api/errors/catalog", "Error middleware for Accept: application/problem+json"],
    detection_rule: "Request with Accept: application/problem+json or X-Machine-Client: true header",
  },
  openapi: {
    "/api/errors/catalog": {
      get: {
        operationId: "getErrorCatalog",
        summary: "Error catalog with recovery actions",
        description: "Returns all known error codes with RFC 9457 Problem Details format and machine-readable recovery actions.",
        tags: ["Developer Tools"],
        responses: {
          "200": { description: "Error catalog", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    // Error catalog endpoint
    app.get("/api/errors/catalog", (c) => {
      return c.json({
        errors: Object.entries(ERROR_CATALOG).map(([code, detail]) => ({
          code,
          ...detail,
        })),
      });
    });
  },
});
