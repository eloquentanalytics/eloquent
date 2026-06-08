import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { errorEnvelope } from "../server.js";
import { masterOnly } from "./middleware.js";
import type { KeyStore } from "./store.js";

export interface KeyRouteDeps {
  masterKey?: string;
  keyStore?: KeyStore;
}

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

const KeyMetadataSchema = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  revoked: z.boolean(),
});

const IssueKeyBodySchema = z.object({
  label: z.string().optional(),
});

const IssueKeyResponseSchema = z.object({
  key: z.string(),
  id: z.string(),
  label: z.string(),
  createdAt: z.number(),
});

const ListKeysResponseSchema = z.object({
  keys: z.array(KeyMetadataSchema),
});

const RevokeKeyResponseSchema = z.object({
  id: z.string(),
  revoked: z.boolean(),
});

const issueKeyRoute = createRoute({
  method: "post",
  path: "/v1/admin/keys",
  request: {
    body: {
      content: {
        "application/json": {
          schema: IssueKeyBodySchema,
        },
      },
    },
  },
  responses: {
    201: {
      content: {
        "application/json": { schema: IssueKeyResponseSchema },
      },
      description: "Key issued (plaintext shown once)",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
    503: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Key management unavailable",
    },
  },
});

const listKeysRoute = createRoute({
  method: "get",
  path: "/v1/admin/keys",
  responses: {
    200: {
      content: {
        "application/json": { schema: ListKeysResponseSchema },
      },
      description: "List key metadata",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
    503: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Key management unavailable",
    },
  },
});

const revokeKeyRoute = createRoute({
  method: "delete",
  path: "/v1/admin/keys/{id}",
  request: {
    params: z.object({
      id: z.string(),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: RevokeKeyResponseSchema },
      },
      description: "Key revoked",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Key not found",
    },
    503: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Key management unavailable",
    },
  },
});

function requireKeyStore(keyStore: KeyStore | undefined) {
  if (!keyStore) {
    return errorEnvelope(
      "Key management requires a configured key store (DATABASE_URL or REDIS_URL)",
      "server_error",
    );
  }
  return null;
}

export function registerKeyRoutes(
  app: OpenAPIHono,
  deps: KeyRouteDeps,
): void {
  const guard = masterOnly(deps.masterKey);

  app.use("/v1/admin/keys", guard);
  app.use("/v1/admin/keys/*", guard);

  app.openapi(issueKeyRoute, async (c) => {
    const unavailable = requireKeyStore(deps.keyStore);
    if (unavailable) {
      return c.json(unavailable, 503);
    }

    const body = c.req.valid("json");
    // Hono /v1/* middleware in server.ts stamps `correlationId` from
    // incoming X-Request-Id or generates one; thread it through to the
    // KeyStore so the complete -> account hop reuses the same id.
    const requestId = (c as unknown as { get(k: string): string | undefined }).get("correlationId");
    const { key, metadata } = await deps.keyStore!.createKey(
      { label: body.label },
      requestId ? { requestId } : undefined,
    );

    return c.json(
      {
        key,
        id: metadata.id,
        label: metadata.label,
        createdAt: metadata.createdAt,
      },
      201,
    );
  });

  app.openapi(listKeysRoute, async (c) => {
    const unavailable = requireKeyStore(deps.keyStore);
    if (unavailable) {
      return c.json(unavailable, 503);
    }

    const requestId = (c as unknown as { get(k: string): string | undefined }).get("correlationId");
    const keys = await deps.keyStore!.listKeys(requestId ? { requestId } : undefined);
    return c.json({ keys }, 200);
  });

  app.openapi(revokeKeyRoute, async (c) => {
    const unavailable = requireKeyStore(deps.keyStore);
    if (unavailable) {
      return c.json(unavailable, 503);
    }

    const { id } = c.req.valid("param");
    const requestId = (c as unknown as { get(k: string): string | undefined }).get("correlationId");
    const revoked = await deps.keyStore!.revokeById(id, requestId ? { requestId } : undefined);
    if (!revoked) {
      return c.json(
        errorEnvelope("Key not found", "invalid_request_error"),
        404,
      );
    }

    return c.json({ id: revoked.id, revoked: true }, 200);
  });
}
