import type { ChatCompletionRequest, ChatCompletionResponse, CapabilityFlags } from "../types.js";

/**
 * Full interaction trace captured on failure for diagnostics.
 * Contains everything needed to reproduce the failure as a test case.
 */
export interface InteractionTrace {
  correlationId: string;
  timestamp: string;
  model: string;
  /** The original request as received by Eloquent Complete */
  originalRequest: ChatCompletionRequest;
  /** Capability flags resolved for this model */
  capabilities?: {
    native: CapabilityFlags;
    requested: CapabilityFlags;
    needed: CapabilityFlags;
  };
  /** The transformed request as sent to LiteLLM */
  transformedRequest?: ChatCompletionRequest;
  /** Raw upstream response (status + body) */
  upstreamResponse?: {
    status: number;
    body: unknown;
  };
  /** The error that caused the failure */
  error: {
    name: string;
    message: string;
    stack?: string;
  };
  /** Total pipeline duration in ms */
  durationMs?: number;
}

/**
 * Mutable collector that accumulates trace data during pipeline execution.
 * Call `toTrace()` on failure to produce the final InteractionTrace.
 */
export class TraceCollector {
  private correlationId: string;
  private model: string;
  private originalRequest: ChatCompletionRequest;
  private startTime: number;

  private capabilities?: InteractionTrace["capabilities"];
  private transformedRequest?: ChatCompletionRequest;
  private upstreamResponse?: InteractionTrace["upstreamResponse"];

  constructor(correlationId: string, request: ChatCompletionRequest) {
    this.correlationId = correlationId;
    this.model = request.model;
    this.originalRequest = request;
    this.startTime = Date.now();
  }

  setCapabilities(caps: InteractionTrace["capabilities"]): void {
    this.capabilities = caps;
  }

  setTransformedRequest(req: ChatCompletionRequest): void {
    this.transformedRequest = req;
  }

  setUpstreamResponse(status: number, body: unknown): void {
    this.upstreamResponse = { status, body };
  }

  /** Finalize trace on failure */
  toTrace(err: unknown): InteractionTrace {
    const error = err instanceof Error
      ? { name: err.name, message: err.message, stack: err.stack }
      : { name: "UnknownError", message: String(err) };

    return {
      correlationId: this.correlationId,
      timestamp: new Date().toISOString(),
      model: this.model,
      originalRequest: this.originalRequest,
      capabilities: this.capabilities,
      transformedRequest: this.transformedRequest,
      upstreamResponse: this.upstreamResponse,
      error,
      durationMs: Date.now() - this.startTime,
    };
  }
}
