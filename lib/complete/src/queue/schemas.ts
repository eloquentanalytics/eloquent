import { z } from "@hono/zod-openapi";

// Reuse the same passthrough request schema from server.ts
export const QueueRequestSchema = z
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

export const QueuedResponseSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion.queued"),
  created: z.number(),
  model: z.string(),
  status_url: z.string(),
  choices: z.array(
    z.object({
      index: z.number(),
      message: z.object({
        role: z.literal("assistant"),
        content: z.string(),
      }),
      finish_reason: z.literal("queued"),
    }),
  ),
});

export const StatusPendingResponseSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion.queued"),
  created: z.number(),
  model: z.string(),
  status: z.string(),
  attempts: z.number(),
  max_attempts: z.number(),
  choices: z.array(
    z.object({
      index: z.number(),
      message: z.object({
        role: z.literal("assistant"),
        content: z.string(),
      }),
      finish_reason: z.literal("queued"),
    }),
  ),
});

export const CompletedResponseSchema = z.object({}).passthrough();

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});
