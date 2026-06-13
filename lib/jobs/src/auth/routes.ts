/**
 * Admin key-management routes (SPEC §5.11). Master-key gated; delegates
 * all writes to the shared `eloquentsurfaces/auth` AccountClient (the only
 * write path, auth.md §6). Reads never touch account.api_keys directly.
 *
 *   POST   /v1/admin/keys      → AccountClient.createServiceKey
 *   GET    /v1/admin/keys      → AccountClient.listServiceKeys
 *   DELETE /v1/admin/keys/{id} → AccountClient.deleteKey, then
 *                                validator.clearCache() on success
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import type { AccountClient, KeyValidator } from "eloquentsurfaces/auth";
import { errorEnvelope } from "../server.js";

export interface KeyRouteDeps {
  masterKey?: string;
  /** Shared write-path client (auth.md §6). Absent → key management 503. */
  accountClient?: AccountClient;
  /** The same validator instance the API middleware uses (cache clear on revoke). */
  validator?: KeyValidator;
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
      content: { "application/json": { schema: IssueKeyBodySchema } },
    },
  },
  responses: {
    201: {
      content: { "application/json": { schema: IssueKeyResponseSchema } },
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
      content: { "application/json": { schema: ListKeysResponseSchema } },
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
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      content: { "application/json": { schema: RevokeKeyResponseSchema } },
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

/**
 * Master-key gate (SPEC §4.3, §5.11). Mirrors the pre-adoption masterOnly
 * shape: 503 when the master key is unconfigured (key management is
 * unavailable), 401 when present but the bearer is not the master key.
 */
function masterGate(masterKey?: string): MiddlewareHandler {
  return async (c, next) => {
    if (!masterKey) {
      return c.json(
        errorEnvelope("Key management requires ELOQUENT_API_KEY", "server_error"),
        503,
      );
    }
    const header = c.req.header("authorization") ?? "";
    const token = header.replace(/^Bearer\s+/i, "");
    if (token !== masterKey) {
      return c.json(errorEnvelope("Unauthorized", "authentication_error"), 401);
    }
    await next();
  };
}

function requireClient(accountClient: AccountClient | undefined) {
  if (!accountClient) {
    return errorEnvelope(
      "Key management requires a configured account client (ACCOUNT_BASE_URL / ACCOUNT_API_KEY)",
      "server_error",
    );
  }
  return null;
}

/** Pull the inbound correlation id (stamped by installHonoLogging) for the hop. */
function callCtx(c: unknown): { requestId: string } | undefined {
  const requestId = (c as { get(k: string): string | undefined }).get(
    "correlationId",
  );
  return requestId ? { requestId } : undefined;
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

function rowToMetadata(row: unknown): {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revoked: boolean;
} {
  const r = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  return {
    id: typeof r.id === "string" ? r.id : "",
    label: typeof r.label === "string" ? r.label : "",
    createdAt: toEpochMs(r.created_at),
    lastUsedAt: r.last_used_at != null ? toEpochMs(r.last_used_at) : null,
    revoked: r.revoked_at != null,
  };
}

export function registerKeyRoutes(app: OpenAPIHono, deps: KeyRouteDeps): void {
  const guard = masterGate(deps.masterKey);
  app.use("/v1/admin/keys", guard);
  app.use("/v1/admin/keys/*", guard);

  app.openapi(issueKeyRoute, async (c) => {
    const unavailable = requireClient(deps.accountClient);
    if (unavailable) return c.json(unavailable, 503);

    const body = c.req.valid("json");
    const raw = await deps.accountClient!.createServiceKey(
      body.label != null ? { label: body.label } : {},
      callCtx(c),
    );
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const meta = rowToMetadata(r);
    return c.json(
      {
        key: typeof r.key === "string" ? r.key : "",
        id: meta.id,
        label: meta.label,
        createdAt: meta.createdAt,
      },
      201,
    );
  });

  app.openapi(listKeysRoute, async (c) => {
    const unavailable = requireClient(deps.accountClient);
    if (unavailable) return c.json(unavailable, 503);

    const rows = await deps.accountClient!.listServiceKeys(callCtx(c));
    return c.json({ keys: rows.map(rowToMetadata) }, 200);
  });

  app.openapi(revokeKeyRoute, async (c) => {
    const unavailable = requireClient(deps.accountClient);
    if (unavailable) return c.json(unavailable, 503);

    const { id } = c.req.valid("param");
    const revoked = await deps.accountClient!.deleteKey(id, callCtx(c));
    if (!revoked) {
      return c.json(errorEnvelope("Key not found", "invalid_request_error"), 404);
    }
    // A real revocation happened — drop the validator cache so the key is
    // not served stale from this instance (auth.md §3.2).
    deps.validator?.clearCache();
    const meta = rowToMetadata(revoked);
    return c.json({ id: meta.id || id, revoked: true }, 200);
  });
}
