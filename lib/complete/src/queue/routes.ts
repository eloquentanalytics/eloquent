import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { RedisQueueClient } from "./client.js";
import type { ModelRegistry } from "../registry.js";
import {
  QueueRequestSchema,
  QueuedResponseSchema,
  StatusPendingResponseSchema,
  CompletedResponseSchema,
  ErrorEnvelopeSchema,
} from "./schemas.js";
import { errorEnvelope } from "../server.js";
import { validateRequest, UnknownModelError, InvalidModelIdError } from "../handler.js";
import { IncompatibleRequestError } from "../capabilities.js";
import { generateCorrelationId } from "../observability/context.js";

export interface QueueRouteDeps {
  client: RedisQueueClient;
  registry?: ModelRegistry;
}

// --- Route Definitions ---

const enqueueRoute = createRoute({
  method: "post",
  path: "/v1/queue/chat/completions",
  request: {
    body: {
      content: {
        "application/json": { schema: QueueRequestSchema },
      },
    },
  },
  responses: {
    202: {
      content: {
        "application/json": { schema: QueuedResponseSchema },
      },
      description: "Request enqueued",
    },
    400: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Incompatible request",
    },
    404: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Model not found",
    },
    503: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Queue unavailable",
    },
  },
});

const statusRoute = createRoute({
  method: "get",
  path: "/v1/queue/status/{id}",
  request: {
    params: z.object({
      id: z.string(),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: CompletedResponseSchema },
      },
      description: "Job completed",
    },
    202: {
      content: {
        "application/json": { schema: StatusPendingResponseSchema },
      },
      description: "Job still processing",
    },
    404: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Job not found",
    },
    422: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Job failed",
    },
    503: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Queue unavailable",
    },
  },
});

// --- Route Registration ---

export function registerQueueRoutes(
  app: OpenAPIHono,
  deps: QueueRouteDeps,
): void {
  app.openapi(enqueueRoute, async (c) => {
    try {
      const request = c.req.valid("json");

      if (deps.registry) {
        validateRequest(request as any, deps.registry);
      }

      const correlationId: string =
        c.req.header("x-request-id") ?? generateCorrelationId();
      const job = await deps.client.enqueue(request as any, { correlationId });
      return c.json(
        {
          id: job.id,
          object: "chat.completion.queued" as const,
          created: Math.floor(job.createdAt / 1000),
          model: job.model,
          status_url: `/v1/queue/status/${job.id}`,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant" as const,
                content: "Request queued.",
              },
              finish_reason: "queued" as const,
            },
          ],
        },
        202,
      );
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
      return c.json(
        errorEnvelope("Queue service unavailable", "server_error"),
        503,
      );
    }
  });

  app.openapi(statusRoute, async (c) => {
    const { id } = c.req.valid("param");

    try {
      const job = await deps.client.getJob(id);
      if (!job) {
        return c.json(
          errorEnvelope("Job not found", "invalid_request_error"),
          404,
        );
      }

      if (job.status === "completed" && job.result) {
        return c.json(job.result, 200);
      }

      if (job.status === "failed" && job.error) {
        const body = job.trace
          ? { ...job.error, trace: job.trace }
          : job.error;
        return c.json(body, 422);
      }

      // pending or processing
      return c.json(
        {
          id: job.id,
          object: "chat.completion.queued" as const,
          created: Math.floor(job.createdAt / 1000),
          model: job.model,
          status: job.status,
          attempts: job.attempts,
          max_attempts: job.maxAttempts,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant" as const,
                content: `Request queued. Attempt ${job.attempts} of ${job.maxAttempts}.`,
              },
              finish_reason: "queued" as const,
            },
          ],
        },
        202,
      );
    } catch {
      return c.json(
        errorEnvelope("Queue service unavailable", "server_error"),
        503,
      );
    }
  });
}
