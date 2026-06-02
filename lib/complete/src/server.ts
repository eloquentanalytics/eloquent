import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { HandlerDeps } from "./handler.js";
import { resolveAuth, requireAuth } from "./auth/middleware.js";
import type { KeyStore } from "./auth/store.js";
import { handleChatCompletion, UnknownModelError, InvalidModelIdError } from "./handler.js";
import { IncompatibleRequestError } from "./capabilities.js";
import { UpstreamError } from "./upstream/errors.js";
import type { OpenAIErrorEnvelope } from "./upstream/errors.js";
import { rateLimiter } from "./rate-limit.js";
import { generateCorrelationId } from "./observability/context.js";
import type { RequestContext } from "./observability/context.js";
import type { Logger } from "pino";

// --- Zod Schemas ---

const ChatCompletionRequestSchema = z
  .object({
    model: z.string(),
    messages: z.array(
      z
        .object({
          role: z.enum(["system", "user", "assistant", "tool"]),
          content: z.union([
            z.string(),
            z.array(
              z
                .object({ type: z.string(), text: z.string() })
                .passthrough(),
            ),
          ]),
          name: z.string().optional(),
          tool_call_id: z.string().optional(),
          tool_calls: z.array(z.any()).optional(),
          reasoning_content: z.string().optional(),
        })
        .passthrough(),
    ),
    tools: z.array(z.any()).optional(),
    tool_choice: z.any().optional(),
    web_search_options: z.object({}).passthrough().optional(),
    reasoning_effort: z.enum(["none", "low", "medium", "high"]).optional(),
    temperature: z.number().optional(),
    max_tokens: z.number().optional(),
    stream: z.boolean().optional(),
  })
  .passthrough();

const ChatCompletionResponseSchema = z.object({}).passthrough();

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

// --- Route ---

const chatCompletionRoute = createRoute({
  method: "post",
  path: "/v1/chat/completions",
  request: {
    body: {
      content: {
        "application/json": {
          schema: ChatCompletionRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: ChatCompletionResponseSchema },
      },
      description: "Chat completion response",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Model not found",
    },
    500: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Server error",
    },
  },
});

// --- App Factory ---

export function errorEnvelope(
  message: string,
  type: string,
): OpenAIErrorEnvelope {
  return { error: { message, type, param: null, code: null } };
}

export interface AppOptions {
  logger?: Logger;
  keyStore?: KeyStore;
}

export function createApp(deps: HandlerDeps, opts?: AppOptions): OpenAPIHono {
  const app = new OpenAPIHono();
  const rootLogger = opts?.logger ?? deps.logger;

  // Correlation ID middleware on /v1/*
  app.use("/v1/*", async (c, next) => {
    const correlationId =
      c.req.header("x-request-id") ?? generateCorrelationId();
    (c as any).set("correlationId", correlationId);
    c.header("x-request-id", correlationId);

    if (rootLogger) {
      const childLogger = rootLogger.child({ correlationId });
      (c as any).set("logger", childLogger);
    }

    await next();
  });

  // Resolve auth before rate limit so valid keys bypass IP limiting
  app.use(
    "/v1/*",
    resolveAuth({
      masterKey: deps.eloquentApiKey,
      store: opts?.keyStore,
    }),
  );

  // Rate limiting on /v1/* (authorized requests bypass)
  app.use("/v1/*", rateLimiter({ eloquentApiKey: deps.eloquentApiKey }));

  // Require master or issued key when ELOQUENT_API_KEY is configured
  if (deps.eloquentApiKey) {
    app.use("/v1/*", requireAuth(deps.eloquentApiKey));
  }

  // OpenAPI spec (no auth required)
  app.doc("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Eloquent Complete",
      version: "1.0.0",
      description:
        "OpenAI-compatible completion service that normalizes and synthesizes capabilities across AI providers. Requests can block for a response or be processed asynchronously via the queue.",
    },
  });

  app.openapi(chatCompletionRoute, async (c) => {
    const request = c.req.valid("json");
    const correlationId: string = (c as any).get("correlationId") ?? generateCorrelationId();
    const logger: Logger | undefined = (c as any).get("logger");

    const ctx: RequestContext = {
      correlationId,
      logger: logger ?? rootLogger!,
    };

    try {
      const response = await handleChatCompletion(request as any, deps, ctx);
      return c.json(response, 200);
    } catch (err) {
      if (err instanceof InvalidModelIdError) {
        return c.json(
          errorEnvelope(err.message, "invalid_request_error"),
          400,
        );
      }
      if (err instanceof UnknownModelError) {
        return c.json(
          errorEnvelope(err.message, "invalid_request_error"),
          404,
        );
      }
      if (err instanceof IncompatibleRequestError) {
        return c.json(
          errorEnvelope(err.message, "invalid_request_error"),
          400,
        );
      }
      if (err instanceof UpstreamError) {
        return c.json(err.envelope, err.status as any);
      }
      const msg =
        err instanceof Error ? err.message : "Internal server error";
      return c.json(errorEnvelope(msg, "server_error"), 500);
    }
  });

  return app;
}
