import { Hono } from "hono";
import { swaggerUI } from "@hono/swagger-ui";
import { collectOpenApiPaths } from "../surfaces/registry.js";

const openapi = new Hono();

const spec = {
  openapi: "3.1.0",
  info: {
    title: "Eloquent Poll API",
    version: "2.0.0",
    description: "Let AI models vote on your questions. Present discrete options, models pick their preferred choice, results tallied algorithmically via First Past the Post.",
  },
  servers: [
    { url: "/", description: "Current server" },
  ],
  paths: {
    "/api/poll": {
      post: {
        operationId: "createPoll",
        summary: "Create and run a poll",
        description: "Submit a question with discrete options. Multiple AI models independently vote on their preferred option. Results are tallied using the specified poll type (currently FPTP).",
        tags: ["Polls"],
        security: [{ cookieAuth: [] }, { bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CreatePollRequest" },
              example: {
                question: "Which programming language is best for building web APIs?",
                options: ["Python", "TypeScript", "Go", "Rust"],
                poll_type: "fptp",
                preset: "fast_and_cheap",
                confidence_threshold: 0.95,
                max_cost_usd: 1.0,
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Poll completed successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PollResponse" },
              },
            },
          },
          "400": {
            description: "Validation error",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "402": {
            description: "Insufficient balance",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "500": {
            description: "Poll execution failed",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/results/recent": {
      get: {
        operationId: "getRecentResults",
        summary: "Get recent poll results",
        description: "Returns the last 5 poll results for the authenticated user. Used for the landing page feed.",
        tags: ["Results"],
        security: [{ cookieAuth: [] }],
        responses: {
          "200": {
            description: "List of recent results",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: { $ref: "#/components/schemas/RecentResult" },
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/results/{resultId}": {
      get: {
        operationId: "getResultDetail",
        summary: "Get poll result detail",
        description: "Public, shareable endpoint. Returns full poll result including question, options, tally, and per-model votes. Does not include cost data.",
        tags: ["Results"],
        parameters: [
          {
            name: "resultId",
            in: "path",
            required: true,
            description: "Poll result ID (e.g. EP-2026-03-30-abc123)",
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Full poll result",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ResultDetail" },
              },
            },
          },
          "404": {
            description: "Result not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/results": {
      get: {
        operationId: "getResultHistory",
        summary: "Get paginated result history",
        description: "Returns paginated list of the authenticated user's poll results.",
        tags: ["Results"],
        security: [{ cookieAuth: [] }],
        parameters: [
          {
            name: "limit",
            in: "query",
            description: "Max results to return (default 20, max 100)",
            schema: { type: "integer", default: 20, maximum: 100 },
          },
          {
            name: "offset",
            in: "query",
            description: "Number of results to skip",
            schema: { type: "integer", default: 0 },
          },
        ],
        responses: {
          "200": {
            description: "Paginated result list",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: { $ref: "#/components/schemas/HistoryResult" },
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/health": {
      get: {
        operationId: "healthCheck",
        summary: "Health check",
        description: "Returns service health status and database connectivity.",
        tags: ["System"],
        responses: {
          "200": {
            description: "Healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", enum: ["ok"] },
                    db: { type: "string", enum: ["ok", "error"] },
                    version: { type: "string", description: "package.json version (bump to verify deploys)" },
                    git_commit: { type: "string", nullable: true, description: "Deploy commit short SHA when available" },
                    timestamp: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/auth/login": {
      get: {
        operationId: "login",
        summary: "Initiate login",
        description: "Redirects to Auth0 OAuth2 authorization flow.",
        tags: ["Auth"],
        responses: {
          "302": { description: "Redirect to Auth0 login" },
        },
      },
    },
    "/api/auth/callback": {
      get: {
        operationId: "authCallback",
        summary: "OAuth callback",
        description: "Handles Auth0 callback, exchanges code for tokens, creates session.",
        tags: ["Auth"],
        parameters: [
          { name: "code", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: {
          "302": { description: "Redirect to dashboard on success" },
          "401": { description: "Authentication failed" },
        },
      },
    },
    "/api/auth/logout": {
      get: {
        operationId: "logout",
        summary: "Logout",
        description: "Clears session and redirects to Auth0 logout.",
        tags: ["Auth"],
        responses: {
          "302": { description: "Redirect to Auth0 logout" },
        },
      },
    },
    "/api/auth/me": {
      get: {
        operationId: "getCurrentUser",
        summary: "Get current user",
        description: "Returns the currently authenticated user's info.",
        tags: ["Auth"],
        security: [{ cookieAuth: [] }],
        responses: {
          "200": {
            description: "User info",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    userId: { type: "string", format: "uuid" },
                    email: { type: "string", format: "email" },
                  },
                },
              },
            },
          },
          "401": { description: "Not authenticated" },
        },
      },
    },
    "/api/mcp": {
      post: {
        operationId: "mcpEndpoint",
        summary: "Model Context Protocol endpoint",
        description: "Streamable HTTP transport for MCP. Provides tools: poll_question, get_poll_result, get_balance. Authenticate with Bearer API key.",
        tags: ["MCP"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: {
          "200": {
            description: "MCP response",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/keys": {
      get: {
        operationId: "listApiKeys",
        summary: "List API keys",
        description: "Returns all API keys for the authenticated user (active and revoked). Key hashes are never returned.",
        tags: ["Keys"],
        security: [{ cookieAuth: [] }, { bearerApiKey: [] }],
        responses: {
          "200": {
            description: "List of API keys",
            content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/ApiKey" } } } },
          },
          "401": { description: "Authentication required", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
      post: {
        operationId: "createApiKey",
        summary: "Create API key",
        description: "Generate a new API key. The plaintext key is returned ONCE in the response. Store it securely.",
        tags: ["Keys"],
        security: [{ cookieAuth: [] }, { bearerApiKey: [] }],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { label: { type: "string", maxLength: 64, description: "Human-readable label for the key" } },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "API key created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    id: { type: "string", format: "uuid" },
                    key: { type: "string", description: "Plaintext API key (shown once)" },
                    key_prefix: { type: "string" },
                    label: { type: "string" },
                    created_at: { type: "string", format: "date-time" },
                    warning: { type: "string" },
                  },
                },
              },
            },
          },
          "401": { description: "Authentication required", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/keys/{keyId}": {
      delete: {
        operationId: "revokeApiKey",
        summary: "Revoke API key",
        description: "Permanently revoke an API key. The key will no longer work for authentication.",
        tags: ["Keys"],
        security: [{ cookieAuth: [] }, { bearerApiKey: [] }],
        parameters: [
          { name: "keyId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Key revoked", content: { "application/json": { schema: { type: "object", properties: { revoked: { type: "boolean" } } } } } },
          "404": { description: "Key not found or already revoked", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/surfaces": {
      get: {
        operationId: "listSurfaces",
        summary: "List interaction surfaces",
        description:
          "Returns metadata for every interaction surface exposed by this deployment: pattern IDs, categories, descriptions, user stories, user types, artifacts (for tooling), and detection hints. Use this endpoint to discover capabilities programmatically.",
        tags: ["Surfaces"],
        responses: {
          "200": {
            description: "Array of surface metadata",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      pattern_id: { type: "string" },
                      category: { type: "string", enum: ["standard", "emerging", "speculative"] },
                      user_types: {
                        type: "array",
                        items: { type: "string", enum: ["human", "coding_agent", "browser_agent"] },
                        description: "Likely user kinds for this surface",
                      },
                      description: { type: "string" },
                      user_story: { type: "string", description: "Short user story, including why an agent uses this surface" },
                      artifacts: { type: "array", items: { type: "string" } },
                      detection_rule: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      cookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "ep_session",
        description: "Encrypted session cookie set after Auth0 login",
      },
      bearerApiKey: {
        type: "http",
        scheme: "bearer",
        description: "API key (ep_k_...) for programmatic access. Create via POST /api/keys.",
      },
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "API key for MCP access (ep_k_... key or deprecated auth0_user_id)",
      },
    },
    schemas: {
      Error: {
        type: "object",
        properties: {
          error: { type: "string" },
        },
        required: ["error"],
      },
      CreatePollRequest: {
        type: "object",
        required: ["options"],
        properties: {
          question: {
            type: "string",
            minLength: 10,
            description: "The question to poll models on (primary field)",
          },
          prompt: {
            type: "string",
            minLength: 10,
            description: "Backward-compatible alias for question",
            deprecated: true,
          },
          options: {
            type: "array",
            items: { type: "string", maxLength: 200 },
            minItems: 2,
            maxItems: 10,
            uniqueItems: true,
            description: "Discrete options for models to vote on",
          },
          poll_type: {
            type: "string",
            enum: ["fptp"],
            default: "fptp",
            description: "Voting method. Currently only First Past the Post.",
          },
          preset: {
            type: "string",
            default: "fast_and_cheap",
            description: "Tag-based model preset (default fast_and_cheap). Named groups include generalist, fast_and_cheap, efficient_generalist, frontier_generalist, budget, code, etc. Omit when using model_selection_hint for intelligent selection.",
          },
          confidence_threshold: {
            type: "number",
            minimum: 0,
            maximum: 1,
            default: 0.95,
            description: "How sure the system needs to be before early termination (0-1)",
          },
          max_cost_usd: {
            type: "number",
            exclusiveMinimum: 0,
            default: 1.0,
            description: "Maximum amount to spend on this poll in USD",
          },
        },
      },
      VoteResult: {
        type: "object",
        properties: {
          model_id: { type: "string", description: "Model identifier" },
          success: { type: "boolean" },
          chosen_option: { type: "string", nullable: true, description: "The option this model voted for, or null if tool call failed" },
          transition: { type: "string", description: "DIAL transition name (always 'vote')" },
          latency_ms: { type: "integer", description: "Model response time in milliseconds" },
          estimated_cost: { type: "number", description: "Estimated cost in USD" },
          error: { type: "string", nullable: true },
        },
      },
      PollResponse: {
        type: "object",
        properties: {
          poll_id: { type: "string", description: "Unique result ID (e.g. EP-2026-03-30-abc123)" },
          status: { type: "string", enum: ["success", "partial", "failed"] },
          outcome: { type: "string", description: "Winning option text, 'tie', or 'no_votes'" },
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          poll_type: { type: "string", enum: ["fptp"] },
          winning_option: { type: "string", nullable: true, description: "The option with the most votes, or null on tie/no votes" },
          is_tie: { type: "boolean" },
          confidence_threshold: { type: "number", description: "Configured confidence threshold (0-1)" },
          max_cost_usd: { type: "number", description: "Configured maximum cost in USD" },
          early_terminated: { type: "boolean", description: "Whether the poll terminated before exhausting the full roster" },
          termination_reason: { type: "string", nullable: true, enum: ["mathematical_lock", "confidence", "budget", "roster_exhausted"], description: "Why the poll terminated" },
          models_skipped: { type: "integer", description: "Number of models not invoked due to early termination" },
          tally: {
            type: "object",
            additionalProperties: { type: "integer" },
            description: "Map of option -> vote count",
          },
          votes: { type: "array", items: { $ref: "#/components/schemas/VoteResult" } },
          timing: {
            type: "object",
            properties: {
              gather_ms: { type: "integer" },
              total_ms: { type: "integer" },
            },
          },
          costs: {
            type: "object",
            properties: {
              total_estimated_cost: { type: "number" },
            },
          },
        },
      },
      RecentResult: {
        type: "object",
        properties: {
          resultId: { type: "string" },
          pollType: { type: "string" },
          winningOption: { type: "string", nullable: true },
          isTie: { type: "boolean" },
          modelsRequested: { type: "integer" },
          modelsSucceeded: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      ResultDetail: {
        type: "object",
        properties: {
          poll_id: { type: "string" },
          status: { type: "string", enum: ["success", "partial", "failed"] },
          question: { type: "string", nullable: true },
          options: { type: "array", items: { type: "string" } },
          poll_type: { type: "string" },
          winning_option: { type: "string", nullable: true },
          is_tie: { type: "boolean" },
          confidence_threshold: { type: "number", nullable: true },
          max_cost_usd: { type: "number", nullable: true },
          early_terminated: { type: "boolean" },
          termination_reason: { type: "string", nullable: true },
          models_skipped: { type: "integer" },
          tally: { type: "object", additionalProperties: { type: "integer" } },
          votes: { type: "array", items: { $ref: "#/components/schemas/VoteResult" } },
          models_requested: { type: "integer" },
          models_succeeded: { type: "integer" },
          models_failed: { type: "integer" },
          timing: {
            type: "object",
            properties: {
              gather_ms: { type: "integer" },
              total_ms: { type: "integer" },
            },
          },
          created_at: { type: "string", format: "date-time" },
        },
      },
      HistoryResult: {
        type: "object",
        properties: {
          resultId: { type: "string" },
          status: { type: "string" },
          pollType: { type: "string" },
          winningOption: { type: "string", nullable: true },
          isTie: { type: "boolean" },
          modelsRequested: { type: "integer" },
          modelsSucceeded: { type: "integer" },
          totalCostUsd: { type: "string" },
          totalMs: { type: "integer", nullable: true },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      Balance: {
        type: "object",
        properties: {
          balance_cents: { type: "integer" },
          balance: { type: "string", description: "Formatted balance (e.g. $5.00)" },
          usage_cents: { type: "integer" },
        },
      },
      ApiKey: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          key_prefix: { type: "string", description: "First 10 characters of the key" },
          label: { type: "string" },
          last_used_at: { type: "string", format: "date-time", nullable: true },
          revoked_at: { type: "string", format: "date-time", nullable: true },
          created_at: { type: "string", format: "date-time" },
        },
      },
    },
  },
  tags: [
    { name: "Polls", description: "Create and run polls" },
    { name: "Results", description: "Retrieve poll results" },
    { name: "Billing", description: "Balance, checkout, and x402 deposits" },
    { name: "Keys", description: "API key management" },
    { name: "Wallet", description: "Wallet authentication via SIWE and key management" },
    { name: "Auth", description: "Authentication via Auth0" },
    { name: "MCP", description: "Model Context Protocol integration" },
    { name: "System", description: "Health and diagnostics" },
    { name: "Agent Discovery", description: "A2A, plugin manifests, agent cards, routing descriptions" },
    { name: "Developer Tools", description: "Examples, skill bundles, graph export, intents" },
    { name: "Async Polling", description: "Stateful lifecycle, streaming" },
    { name: "Analytics", description: "Reputation, feedback, behavioral profiles" },
    { name: "Invocation", description: "Quick-poll, dry-run, cost estimates" },
    { name: "Surfaces", description: "Registry catalog" },
    { name: "Models", description: "LiteLLM proxy registry variants (GET /api/models, ~1h cache)" },
    { name: "Payment", description: "Payment methods: Stripe checkout, x402 deposits, SIWE wallet auth, balance queries" },
  ],
};

// Serve OpenAPI JSON (merge surface-contributed paths at request time)
openapi.get("/api/openapi.json", (c) => {
  const surfacePaths = collectOpenApiPaths();
  const merged = {
    ...spec,
    paths: { ...spec.paths, ...surfacePaths },
  };
  return c.json(merged);
});

// Serve Swagger UI
openapi.get(
  "/api/docs",
  swaggerUI({ url: "/api/openapi.json" }),
);

export { openapi };
