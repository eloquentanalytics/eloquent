/**
 * Reference re-export of the shared error code, plus an optional app-edge net.
 * The PRIMARY error path is the per-surface traced wrapper (see tracer.ts) which
 * calls commonErrorHandler before emission; this edge handler only catches
 * throws that escape the surface layer entirely.
 */

export {
  BackendError,
  ToolNotFoundError,
  UnauthorizedError,
  ValidationError,
  commonErrorHandler,
} from "../errors.js";

/** Last-resort edge handler for Hono's app.onError. Not where surfaces get their outcome. */
export function edgeErrorHandler(err: unknown): Response {
  const body = {
    type: "https://eloquentsurfaces.dev/errors/internal",
    title: "Internal Server Error",
    status: 500,
    detail: err instanceof Error ? err.message : "An unexpected error occurred.",
  };
  return new Response(JSON.stringify(body), {
    status: 500,
    headers: { "content-type": "application/problem+json" },
  });
}
