/**
 * Library error taxonomy + the shared RFC 9457 (application/problem+json)
 * mapper. Framework-neutral: takes the neutral RequestContext, returns a web
 * standard Response, and sets `outcome` on request scope as a side effect.
 *
 * rejected = client/4xx, error = server/5xx — exactly the `outcome` split so
 * telemetry and HTTP status never disagree.
 */

import type { RequestContext } from "./types.js";

export class ValidationError extends Error {
  override name = "ValidationError";
}

export class UnauthorizedError extends Error {
  override name = "UnauthorizedError";
}

/** The surface chose the tool, not the client — so this is a server-side error. */
export class ToolNotFoundError extends Error {
  override name = "ToolNotFoundError";
  constructor(tool: string) {
    super(`No backend handler registered for tool: ${tool}`);
  }
}

export class BackendError extends Error {
  override name = "BackendError";
  /** Optional upstream status to surface (defaults to 502). */
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail: string;
  outcome: "error" | "rejected";
}

const PROBLEM_BASE = "https://eloquentsurfaces.dev/errors/";

function classify(err: unknown): ProblemDetail {
  if (err instanceof ValidationError) {
    return {
      type: `${PROBLEM_BASE}validation-error`,
      title: "Validation Error",
      status: 400,
      detail: err.message || "The request failed validation.",
      outcome: "rejected",
    };
  }
  if (err instanceof UnauthorizedError) {
    return {
      type: `${PROBLEM_BASE}unauthorized`,
      title: "Unauthorized",
      status: 401,
      detail: err.message || "Authentication is required for this surface.",
      outcome: "rejected",
    };
  }
  if (err instanceof ToolNotFoundError) {
    return {
      type: `${PROBLEM_BASE}tool-not-found`,
      title: "Tool Not Found",
      status: 500,
      detail: err.message,
      outcome: "error",
    };
  }
  if (err instanceof BackendError) {
    return {
      type: `${PROBLEM_BASE}backend-error`,
      title: "Backend Error",
      status: err.status,
      detail: err.message || "The backend failed to produce a result.",
      outcome: "error",
    };
  }
  return {
    type: `${PROBLEM_BASE}internal`,
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred.",
    outcome: "error",
  };
}

/**
 * Map any error (typed taxonomy + unknown throws) to a consistent RFC 9457
 * problem+json Response, and record `outcome` on the request scope.
 */
export function commonErrorHandler(err: unknown, ctx: RequestContext): Response {
  const problem = classify(err);
  ctx.set("outcome", problem.outcome);

  const body: Record<string, unknown> = {
    type: problem.type,
    title: problem.title,
    status: problem.status,
    detail: problem.detail,
    instance: ctx.path,
  };
  const requestId = ctx.get<string>("requestId");
  if (requestId) body.request_id = requestId;

  return new Response(JSON.stringify(body), {
    status: problem.status,
    headers: { "content-type": "application/problem+json" },
  });
}

/**
 * Last-resort edge handler for Hono's app.onError. NOT where surfaces get
 * their outcome — the primary error path is the per-surface traced wrapper
 * (see tracer.ts) which calls commonErrorHandler before emission. This edge
 * handler only catches throws that escape the surface layer entirely.
 */
export function edgeErrorHandler(err: unknown): Response {
  const body = {
    type: `${PROBLEM_BASE}internal`,
    title: "Internal Server Error",
    status: 500,
    detail: err instanceof Error ? err.message : "An unexpected error occurred.",
  };
  return new Response(JSON.stringify(body), {
    status: 500,
    headers: { "content-type": "application/problem+json" },
  });
}
