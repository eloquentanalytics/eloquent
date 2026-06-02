import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { TraceBuffer } from "./buffer.js";

export interface AdminRouteDeps {
  traceBuffer: TraceBuffer;
}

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
    const traces = deps.traceBuffer.getAll();
    return c.json({ traces, count: traces.length }, 200);
  });

  app.openapi(TraceByIdRoute, (c) => {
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
