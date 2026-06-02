import type { Logger } from "pino";

/**
 * Per-request context threaded through the handler pipeline.
 * Carries correlation ID and a child logger scoped to this request.
 */
export interface RequestContext {
  correlationId: string;
  logger: Logger;
  /** Queue job ID, if this request originated from the queue */
  jobId?: string;
}

/** Generate a new correlation ID (UUID v4) */
export function generateCorrelationId(): string {
  return crypto.randomUUID();
}
