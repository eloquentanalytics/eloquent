import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { getAuth } from "eloquentsurfaces/auth";
import type { TraceBuffer } from "./buffer.js";
import { errorEnvelope } from "../server.js";

export interface AdminRouteDeps {
  traceBuffer: TraceBuffer;
}

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

const TracesListRoute = createRoute({
  method: "get",
  path: "/v1/admin/traces",
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            traces: z.array(z.object({}).passthrough()),
            count: z.number(),
          }),
        },
      },
      description: "List of recent failure traces",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Master key required (§11.2)",
    },
  },
});

const TraceByIdRoute = createRoute({
  method: "get",
  path: "/v1/admin/traces/{correlationId}",
  request: {
    params: z.object({
      correlationId: z.string(),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({}).passthrough(),
        },
      },
      description: "Single failure trace",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Master key required (§11.2)",
    },
    404: {
      content: {
        "application/json": {
          schema: z.object({
            error: z.object({ message: z.string(), type: z.string() }),
          }),
        },
      },
      description: "Trace not found",
    },
  },
});

export function registerAdminRoutes(
  app: OpenAPIHono,
  deps: AdminRouteDeps,
): void {
  app.openapi(TracesListRoute, (c) => {
    // §11.2 master-only. The shared auth middleware resolves the master
    // ELOQUENT_API_KEY path to getAuth(c)?.isMaster === true; any issued
    // eqk- key resolves to false; an unauthenticated request resolves to
    // null. Treat anything other than a hard `true` as 401 — mirrors the
    // /v1/admin/jobs gate in jobs-routes.ts.
    if (getAuth(c)?.isMaster !== true) {
      return c.json(
        errorEnvelope("Unauthorized", "authentication_error"),
        401,
      );
    }
    const traces = deps.traceBuffer.getAll();
    return c.json({ traces, count: traces.length }, 200);
  });

  app.openapi(TraceByIdRoute, (c) => {
    // §11.2 master-only (see TracesListRoute).
    if (getAuth(c)?.isMaster !== true) {
      return c.json(
        errorEnvelope("Unauthorized", "authentication_error"),
        401,
      );
    }
    const { correlationId } = c.req.valid("param");
    const trace = deps.traceBuffer.get(correlationId);
    if (!trace) {
      return c.json(
        { error: { message: "Trace not found", type: "not_found" } },
        404,
      );
    }
    return c.json(trace as any, 200);
  });
}
