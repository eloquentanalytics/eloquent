import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Pool } from "pg";
import {
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  getJob,
} from "../jobs.js";
import { errorEnvelope } from "../server.js";

export interface InternalRouteDeps {
  pool: Pool;
  claimWindowMs: number;
}

const ClaimResponseSchema = z.object({
  id: z.string(),
  request: z.record(z.string(), z.unknown()),
  claim_expires_at: z.string(),
  /** §7.2 fencing token. Workers must echo this on heartbeat + deliver. */
  claim_epoch: z.number().int().nonnegative(),
}).nullable();

const HeartbeatBodySchema = z.object({
  claim_specialist_id: z.string().uuid(),
  claim_epoch: z.number().int().nonnegative(),
});

const DeliverBodySchema = z.object({
  claim_specialist_id: z.string().uuid(),
  claim_epoch: z.number().int().nonnegative(),
  result: z.record(z.string(), z.unknown()),
});

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

const claimRoute = createRoute({
  method: "post",
  path: "/v1/internal/claim",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ claim_specialist_id: z.string().uuid() }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ClaimResponseSchema } },
      description: "Claimed a pending job, or null if none available",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
  },
});

const heartbeatRoute = createRoute({
  method: "post",
  path: "/v1/internal/heartbeat/{id}",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: HeartbeatBodySchema } },
    },
  },
  responses: {
    204: { description: "Heartbeat extended" },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Claim not held by this specialist",
    },
  },
});

const deliverRoute = createRoute({
  method: "post",
  path: "/v1/internal/deliver/{id}",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: DeliverBodySchema } },
    },
  },
  responses: {
    204: { description: "Delivered" },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Claim not held by this specialist",
    },
  },
});

const inspectRoute = createRoute({
  method: "get",
  path: "/v1/internal/jobs/{id}",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
      description: "Job row",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Not found",
    },
  },
});

export function registerInternalRoutes(
  app: OpenAPIHono,
  deps: InternalRouteDeps,
): void {
  app.openapi(claimRoute, async (c) => {
    const body = c.req.valid("json");
    const job = await claimNextJob(deps.pool, {
      claimSpecialistId: body.claim_specialist_id,
      claimWindowMs: deps.claimWindowMs,
    });
    if (!job) return c.json(null, 200);
    return c.json(
      {
        id: job.id,
        request: job.request_json as unknown as Record<string, unknown>,
        claim_expires_at: job.claim_expires_at!.toISOString(),
        claim_epoch: job.claim_epoch,
      },
      200,
    );
  });

  app.openapi(heartbeatRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const row = await heartbeatClaim(deps.pool, {
      jobId: id,
      claimSpecialistId: body.claim_specialist_id,
      claimEpoch: body.claim_epoch,
      claimWindowMs: deps.claimWindowMs,
    });
    if (!row) {
      return c.json(
        errorEnvelope("Claim not held by this specialist", "invalid_request_error"),
        404,
      );
    }
    return c.body(null, 204);
  });

  app.openapi(deliverRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const row = await deliverJob(deps.pool, {
      jobId: id,
      claimSpecialistId: body.claim_specialist_id,
      claimEpoch: body.claim_epoch,
      result: body.result as any,
    });
    if (!row) {
      return c.json(
        errorEnvelope("Claim not held by this specialist", "invalid_request_error"),
        404,
      );
    }
    return c.body(null, 204);
  });

  app.openapi(inspectRoute, async (c) => {
    const { id } = c.req.valid("param");
    const row = await getJob(deps.pool, id);
    if (!row) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    return c.json(row as unknown as Record<string, unknown>, 200);
  });
}
