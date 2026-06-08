import OpenAI from "openai";
import { config } from "../config.js";
import { log } from "./logger.js";

/**
 * Queue client for async LLM inference via the complete service.
 *
 * Uses OpenAI SDK with /v1/queue/* endpoints for job submission and polling.
 * Conservative polling: 5s interval, 300s timeout, exponential backoff after 60s.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_call_id?: string;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  tool_choice?: "auto" | "required" | { type: "function"; function: { name: string } };
  temperature?: number;
  max_tokens?: number;
  reasoning_effort?: "none" | "low" | "medium" | "high";
  web_search_options?: { search_context_size?: "small" | "medium" | "large" };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;  // JSON string
  };
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
      reasoning_content?: string;
    };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface JobStatusPending {
  status: "pending" | "processing";
  attempts: number;
  max_attempts: number;
}

export interface JobStatusCompleted {
  status: "completed";
  result: ChatCompletionResponse;
}

export interface JobStatusFailed {
  status: "failed";
  error: {
    message: string;
    type: string;
  };
}

export type JobStatus = JobStatusPending | JobStatusCompleted | JobStatusFailed;

/**
 * Error thrown when queue job fails after all retries.
 */
export class QueueJobFailedError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly errorType: string,
    message: string
  ) {
    super(`Queue job ${jobId} failed: ${message}`);
    this.name = "QueueJobFailedError";
  }
}

/**
 * Error thrown when queue job times out during polling.
 */
export class QueueJobTimeoutError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly elapsedMs: number
  ) {
    super(`Queue job ${jobId} timed out after ${elapsedMs}ms`);
    this.name = "QueueJobTimeoutError";
  }
}

/**
 * Sleep utility for polling.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Initialize OpenAI client pointing at the complete service queue.
 */
function getClient(): OpenAI {
  return new OpenAI({
    baseURL: `${config.COMPLETE_BASE_URL}/v1/queue`,
    apiKey: config.ELOQUENT_API_KEY,
  });
}

/**
 * Submit a chat completion job to the queue.
 * Returns immediately with HTTP 202 and a job ID.
 *
 * @param request - Chat completion request (OpenAI-compatible)
 * @returns Job ID for polling
 */
export async function submitChatCompletion(
  request: ChatCompletionRequest
): Promise<{ jobId: string }> {
  const client = getClient();

  // Submit to /v1/queue/chat/completions
  // The OpenAI SDK appends /chat/completions automatically,
  // so baseURL: /v1/queue results in POST /v1/queue/chat/completions
  const response = await client.chat.completions.create(request as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);

  // Response is a 202 with placeholder content
  // The job ID is in the response.id field
  return { jobId: response.id };
}

export interface PollingOptions {
  /** Fast poll interval in ms (default 5000) */
  fastIntervalMs?: number;
  /** Slow poll interval in ms (default 10000) */
  slowIntervalMs?: number;
  /** Switch to slow interval after this many ms (default 60000) */
  backoffThresholdMs?: number;
  /** Total timeout in ms (default 300000) */
  timeoutMs?: number;
}

/**
 * Poll queue job status until completion or failure.
 *
 * Default polling strategy: 5s fast, 10s slow, 300s timeout.
 * Pass PollingOptions to customize (e.g. 1s fast for lightweight models).
 *
 * @param jobId - Job ID from submitChatCompletion
 * @param opts - Optional polling configuration
 * @returns Final chat completion response
 * @throws QueueJobFailedError if job fails
 * @throws QueueJobTimeoutError if polling exceeds timeout
 */
export async function awaitJobCompletion(
  jobId: string,
  opts?: PollingOptions,
): Promise<ChatCompletionResponse> {
  const POLL_INTERVAL_FAST_MS = opts?.fastIntervalMs ?? 5000;
  const POLL_INTERVAL_SLOW_MS = opts?.slowIntervalMs ?? 10000;
  const BACKOFF_THRESHOLD_MS = opts?.backoffThresholdMs ?? 60000;
  const TIMEOUT_MS = opts?.timeoutMs ?? 300000;

  const startTime = Date.now();
  const headers = {
    Authorization: `Bearer ${config.ELOQUENT_API_KEY}`,
  };

  while (true) {
    const elapsed = Date.now() - startTime;

    // Check timeout
    if (elapsed > TIMEOUT_MS) {
      throw new QueueJobTimeoutError(jobId, elapsed);
    }

    // Poll status endpoint
    const statusUrl = `${config.COMPLETE_BASE_URL}/v1/queue/status/${jobId}`;
    const response = await fetch(statusUrl, { headers });

    // 200 = Job completed successfully
    if (response.status === 200) {
      const result = (await response.json()) as ChatCompletionResponse;
      return result;
    }

    // 422 = Job failed permanently
    if (response.status === 422) {
      const errorBody = (await response.json()) as {
        error: { message: string; type: string };
      };
      throw new QueueJobFailedError(
        jobId,
        errorBody.error.type,
        errorBody.error.message
      );
    }

    // 404 = Job not found or expired
    if (response.status === 404) {
      throw new QueueJobFailedError(
        jobId,
        "not_found",
        "Job not found (may have expired after 24h retention)"
      );
    }

    // 503 = Queue service unavailable
    if (response.status === 503) {
      // Retry with backoff
      await sleep(POLL_INTERVAL_SLOW_MS);
      continue;
    }

    // 202 = Job still pending/processing
    if (response.status === 202) {
      const statusBody = (await response.json()) as {
        status: string;
        attempts: number;
        max_attempts: number;
      };

      // Log attempts for debugging (optional)
      if (process.env.NODE_ENV !== "production") {
        log.debug(
          {
            job_id: jobId,
            status: statusBody.status,
            attempts: statusBody.attempts,
            max_attempts: statusBody.max_attempts,
          },
          "queue_job_poll_status",
        );
      }

      // Wait before next poll (adaptive interval)
      const interval =
        elapsed > BACKOFF_THRESHOLD_MS
          ? POLL_INTERVAL_SLOW_MS
          : POLL_INTERVAL_FAST_MS;
      await sleep(interval);
      continue;
    }

    // Unexpected status code
    throw new Error(
      `Unexpected status ${response.status} when polling job ${jobId}`
    );
  }
}

/**
 * Submit a chat completion job and wait for the result.
 * Convenience method that combines submitChatCompletion + awaitJobCompletion.
 *
 * @param request - Chat completion request
 * @param pollingOptions - Optional polling configuration (use fast intervals for lightweight models)
 * @returns Chat completion response
 */
export async function submitAndAwaitChatCompletion(
  request: ChatCompletionRequest,
  pollingOptions?: PollingOptions,
): Promise<ChatCompletionResponse> {
  const { jobId } = await submitChatCompletion(request);
  return await awaitJobCompletion(jobId, pollingOptions);
}
