import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Logger } from "pino";
import { installHonoLogging } from "eloquentsurfaces/hono";
import {
  createAuthMiddleware,
  getAuth,
  type AccountClient,
  type KeyValidator,
} from "eloquentsurfaces/auth";
import type { HandlerDeps } from "./handler.js";
import { requireAuth, openAiErrorBody } from "./auth/middleware.js";
import {
  createHttpKeyValidator,
  AccountUnreachableError,
} from "./auth/http-key-lookup.js";
import {
  handleChatCompletion,
  IdempotencyConflictError,
  JobExpiredError,
  JobFailedError,
  JobPendingError,
  JobCancelledError,
} from "./handler.js";
import { rateLimiter } from "./rate-limit.js";
import { generateCorrelationId } from "./observability/context.js";
import type { RequestContext } from "./observability/context.js";

// --- Zod Schemas ---

// §5.2.4 — the OpenAI chat-completions request contract. Message content
// is one of the two accepted shapes (plain string, or a {type,text}[]
// content-part array with nested passthrough), and is OPTIONAL because an
// assistant message that carries tool_calls legitimately omits it. Message-
// level keys pass through (nested passthrough) — the conservative-rejection
// rule is top-level only.
const ChatMessageSchema = z
  .object({
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z
      .union([
        z.string(),
        z.array(z.object({ type: z.string(), text: z.string() }).passthrough()),
        z.null(),
      ])
      .optional(),
    name: z.string().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z.array(z.any()).optional(),
    reasoning_content: z.string().optional(),
  })
  .passthrough();

// §5.2.4 — STRICT at the top level: unknown top-level keys are rejected
// (the conservative-rejection mandate of §5.2 step 2). The pre-restoration
// schema was .passthrough() and silently accepted sloppy top-level keys.
// Nested passthrough survives inside messages[], tools[], and
// web_search_options for genuinely provider-specific payloads.
export const ChatCompletionRequestSchema = z
  .object({
    // §5.3.2 Eloquent extension — required worker specialist binding.
    specialist_id: z.string().uuid(),
    model: z.string(),
    messages: z.array(ChatMessageSchema).min(1),
    tools: z.array(z.any()).optional(),
    tool_choice: z.any().optional(),
    web_search_options: z.object({}).passthrough().optional(),
    reasoning_effort: z.enum(["none", "low", "medium", "high"]).optional(),
    temperature: z.number().optional(),
    max_tokens: z.number().optional(),
    stream: z.boolean().optional(),
    // §5.3 — caller-supplied effective-deadline override. Applies to
    // both §5.2 (sync facade) and §5.3 (async submit) — clamped to
    // JOB_MAX_DEADLINE_MS in jobs.ts at the row-insert site.
    deadline_ms: z.number().int().positive().optional(),
  })
  .strict();

const PendingEnvelopeSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion.pending"),
  created: z.number(),
  status: z.string(),
  retry_after_ms: z.number().int().positive(),
  status_url: z.string(),
});

const ChatCompletionResponseSchema = z.object({}).passthrough();

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

// --- Route ---

const chatCompletionRoute = createRoute({
  method: "post",
  path: "/v1/chat/completions",
  request: {
    body: {
      content: {
        "application/json": {
          schema: ChatCompletionRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: ChatCompletionResponseSchema },
      },
      description: "Completion delivered by the bound worker (§5.2.1)",
    },
    202: {
      content: { "application/json": { schema: PendingEnvelopeSchema } },
      description:
        "Wait budget expired with the job still non-terminal. Caller re-POSTs with the same Idempotency-Key or polls /v1/jobs/{id} (§5.2.2).",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Idempotency-Key collision with a different request body",
    },
    422: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description:
        "Request body failed the §5.2.4 contract (unknown top-level key, malformed/missing required field)",
    },
    410: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job cancelled by requestor",
    },
    500: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Server error",
    },
    502: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Worker reported a terminal failure (status='failed')",
    },
    504: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job reached its deadline_at without delivery (status='expired')",
    },
  },
});

// --- App Factory ---

export interface OpenAIErrorEnvelope {
  error: {
    message: string;
    type: string;
    param: string | null;
    code: string | null;
  };
}

export function errorEnvelope(message: string, type: string): OpenAIErrorEnvelope {
  return { error: { message, type, param: null, code: null } };
}

/**
 * §5.2.4 — request-validation hook for the chat-completions / async-submit
 * routes. @hono/zod-openapi defaults a body-schema failure to HTTP 400;
 * the spec (§5 status vocabulary + §5.2 step 2) requires `422` for a body
 * that is schematically valid JSON but semantically rejected — including
 * the conservative top-level unknown-key rejection. This hook intercepts a
 * failed parse on any request part and emits the OpenAI error envelope with
 * status 422 so callers see the spec'd shape, not Hono's default body.
 */
export function requestValidationHook(
  result: { success: boolean; error?: { message?: string } },
  c: { json: (body: unknown, status: 422) => Response },
): Response | undefined {
  if (!result.success) {
    const message = result.error?.message
      ? `Invalid request body: ${result.error.message}`
      : "Invalid request body";
    return c.json(errorEnvelope(message, "invalid_request_error"), 422);
  }
  return undefined;
}

export interface AppOptions {
  logger?: Logger;
  /**
   * HTTP key-lookup config (SPEC §4.5). The validator resolves issued
   * (eqk-) keys by POSTing the plaintext token to account's
   * `POST /api/keys/lookup`, signed with the internal-gate HMAC. When
   * omitted, no /v1/* auth middleware is mounted unless a master key is
   * configured (the master-only path needs no lookup). `internalSecret`
   * is required to validate issued keys; without it issued keys fail
   * closed and only the master bypass authenticates.
   */
  keyLookup?: {
    baseUrl: string;
    apiKey: string;
    internalSecret?: string;
    fetchImpl?: typeof fetch;
  };
  /** Shared write-path client (auth.md §6) — mint/list/revoke service keys. */
  accountClient?: AccountClient;
  /** Specialist id master-key callers are attributed to (auth.md §3.2). */
  masterCallerSpecialistId?: string | null;
  /** Validator cache TTL (KEY_CACHE_TTL_MS); 0 = off. */
  keyCacheTtlMs?: number;
}

export function createApp(deps: HandlerDeps, opts?: AppOptions): OpenAPIHono {
  const app = new OpenAPIHono();
  const rootLogger = opts?.logger ?? deps.logger;
  const masterKey = deps.eloquentApiKey;

  // Key validator (SPEC §4.5) — one instance fronts the /v1/* bearer
  // middleware. Issued (eqk-) keys resolve via an HTTP lookup to account's
  // POST /api/keys/lookup; account touches last_used_at itself while
  // serving it, so there is no onValidKey touch hook (§4.6). Built when a
  // keyLookup config is supplied OR a master key is configured: the
  // master-key path (auth.md §3.2) is a pure string-equality short-circuit
  // that never reaches account, so a master-only deployment still resolves
  // the master bearer to eqAuth. When master is set without keyLookup,
  // issued tokens have no lookup target and correctly fail closed.
  // Surfaces-only unit tests supply neither and skip the auth chain.
  const validator: KeyValidator | undefined =
    opts?.keyLookup || masterKey
      ? createHttpKeyValidator({
          baseUrl: opts?.keyLookup?.baseUrl ?? "",
          apiKey: opts?.keyLookup?.apiKey ?? "",
          ...(opts?.keyLookup?.internalSecret
            ? { internalSecret: opts.keyLookup.internalSecret }
            : {}),
          ...(opts?.keyLookup?.fetchImpl
            ? { fetchImpl: opts.keyLookup.fetchImpl }
            : {}),
          masterKey: masterKey || undefined,
          masterCallerSpecialistId: opts?.masterCallerSpecialistId ?? null,
          cacheTtlMs: opts?.keyCacheTtlMs ?? 0,
        })
      : undefined;
  // Exposed so the entrypoint can share the SAME instance with the admin
  // key routes (cache clear on revoke, auth.md §3.2).
  (app as unknown as { eqValidator?: KeyValidator }).eqValidator = validator;

  // Fail-closed mapping (SPEC §4.5): the HTTP key validator throws
  // AccountUnreachableError when account cannot produce a verdict on a
  // cache miss (transport error, 5xx, or a 401/403 meaning complete's own
  // credentials were rejected). The surfaces auth middleware awaits
  // validate() inside itself, so that throw escapes to this error
  // boundary; map it to 503 with the OpenAI envelope rather than letting it
  // become a 500. Any other error keeps the prior default (500). The job
  // routes catch their own errors before they reach here.
  app.onError((err, c) => {
    if (err instanceof AccountUnreachableError) {
      if (rootLogger) {
        rootLogger.warn({ err: { name: err.name, message: err.message } }, "key_lookup_account_unreachable");
      }
      return c.json(
        errorEnvelope(
          "Key validation is temporarily unavailable",
          "service_unavailable",
        ),
        503,
      );
    }
    const msg = err instanceof Error ? err.message : "Internal server error";
    return c.json(errorEnvelope(msg, "server_error"), 500);
  });

  // Logger install — root, covers every request (including /health). One call
  // wires both the requestLogger middleware (emits one http_request line per
  // request, stamps X-Request-Id, honors inbound X-Request-Id for
  // cross-service correlation) and setDefaultSinkLogger so surface_activation
  // events route through the same pino instance.
  if (rootLogger) {
    installHonoLogging(app, rootLogger);
  }

  // §5.1 unauthenticated health probe. Used by docker-compose health
  // checks and the deploy verification step.
  app.get("/health", async (c) => {
    let db: "ok" | "error" = "error";
    try {
      await deps.pool.query("SELECT 1");
      db = "ok";
    } catch {
      db = "error";
    }
    return c.json({
      status: db === "ok" ? "ok" : "degraded",
      service: "complete",
      db,
      timestamp: new Date().toISOString(),
    }, db === "ok" ? 200 : 503);
  });

  // Correlation ID bridge for /v1/* call sites (server.ts:chat handler,
  // auth/routes.ts:158/181/193) that read `correlationId` from context. The
  // actual id is generated (or honored from inbound X-Request-Id) by
  // installHonoLogging above; this bridge exposes it under the legacy key and
  // attaches a child logger scoped to that id for downstream use.
  app.use("/v1/*", async (c, next) => {
    const requestId = (c as unknown as { get(k: string): unknown }).get(
      "requestId",
    ) as string | undefined;
    if (requestId) {
      (c as unknown as { set(k: string, v: unknown): void }).set(
        "correlationId",
        requestId,
      );
      if (rootLogger) {
        (c as unknown as { set(k: string, v: unknown): void }).set(
          "logger",
          rootLogger.child({ correlationId: requestId }),
        );
      }
    }
    await next();
  });

  // Soft/hard split (auth.md §3.3, SPEC §4.5): the shared middleware
  // resolves a Bearer token into eqAuth WITHOUT failing on a missing/bad
  // token (required:false); the rate limiter sits between; then the
  // complete-local requireAuth hard-fails with the OpenAI envelope when a
  // master key is configured. With no validator (surfaces-only tests) the
  // auth chain is skipped entirely.
  if (validator) {
    app.use(
      "/v1/*",
      createAuthMiddleware(validator, {
        required: false,
        errorBody: openAiErrorBody,
      }),
    );
  }

  app.use("/v1/*", rateLimiter({ eloquentApiKey: deps.eloquentApiKey }));

  if (validator && deps.eloquentApiKey) {
    app.use("/v1/*", requireAuth(deps.eloquentApiKey));
  }

  app.doc("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Eloquent Jobs",
      version: "2.0.0",
      description:
        "Synchronous OpenAI-compatible completion service. Posts a job to the database and holds the connection open while polling for a claimer agent's delivery.",
    },
  });

  app.openapi(chatCompletionRoute, async (c) => {
    const request = c.req.valid("json");
    // Resolve the correlation ID with the same precedence the rest of the
    // /v1/* chain uses: ctx-bridged `correlationId` (set by
    // installHonoLogging when a logger is configured), inbound
    // `x-request-id` header (cross-service correlation chain), or a
    // freshly generated UUID. The header fallback ensures `x-eq-correlation-id`
    // mirrors any caller-supplied id even in deployments (and tests)
    // that don't wire a root logger.
    const correlationId: string =
      (c as any).get("correlationId") ??
      c.req.header("x-request-id") ??
      generateCorrelationId();
    const logger: Logger | undefined = (c as any).get("logger");
    const callerSpecialistId = getAuth(c)?.specialistId ?? null;
    const idempotencyKey = c.req.header("idempotency-key") ?? null;

    // §5.2.1/§5.18/§11.1 — `x-eq-correlation-id` is stamped on every
    // response in the /v1/* chain, regardless of status. The job-scoped
    // `x-eq-job-id` and `x-eq-cache` headers are stamped below once
    // the job row is known.
    c.header("x-eq-correlation-id", correlationId);

    if (!callerSpecialistId) {
      return c.json(
        errorEnvelope(
          "No caller specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    const ctx: RequestContext = {
      correlationId,
      logger: logger ?? rootLogger!,
    };

    // Stamp x-eq-job-id and x-eq-cache once the post-job outcome is
    // known — on success the handler returns them; on failure each of
    // the typed Job*Error classes carries the same shape.
    const stampJobHeaders = (jobId: string, replayed: boolean): void => {
      c.header("x-eq-job-id", jobId);
      c.header("x-eq-cache", replayed ? "hit" : "miss");
    };

    try {
      const result = await handleChatCompletion(
        {
          request: request as any,
          callerSpecialistId,
          specialistId: (request as { specialist_id: string }).specialist_id,
          idempotencyKey,
          deadlineMs: (request as { deadline_ms?: number }).deadline_ms,
        },
        deps,
        ctx,
      );
      stampJobHeaders(result.job.id, result.replayed);
      return c.json(result.response, 200);
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return c.json(errorEnvelope(err.message, "invalid_request_error"), 409);
      }
      if (err instanceof JobCancelledError) {
        stampJobHeaders(err.job.id, err.replayed);
        return c.json(errorEnvelope(err.message, "cancelled"), 410);
      }
      if (err instanceof JobFailedError) {
        stampJobHeaders(err.job.id, err.replayed);
        // Worker-supplied error_json may not match the strict OpenAI
        // envelope schema; normalize it so callers see a well-formed body.
        const raw = err.job.error_json as
          | { error?: { message?: unknown; type?: unknown } }
          | null;
        const message =
          typeof raw?.error?.message === "string" ? raw.error.message : err.message;
        const type =
          typeof raw?.error?.type === "string" ? raw.error.type : "upstream_error";
        return c.json(errorEnvelope(message, type), 502);
      }
      if (err instanceof JobExpiredError) {
        stampJobHeaders(err.job.id, err.replayed);
        // §5.2.3 — past deadline_at. 504.
        return c.json(errorEnvelope(err.message, "timeout"), 504);
      }
      if (err instanceof JobPendingError) {
        // §5.2.2 — wait budget expired, job still healthy. 202 + pending
        // envelope. Caller re-POSTs (idempotency-replay) or polls.
        const job = err.job;
        stampJobHeaders(job.id, err.replayed);
        const retryAfterMs = 1000;
        // §5.18 — `Retry-After` (integer seconds, ceil(retry_after_ms/1000)).
        c.header("Retry-After", Math.ceil(retryAfterMs / 1000).toString());
        return c.json(
          {
            id: job.id,
            object: "chat.completion.pending" as const,
            created: Math.floor(job.created_at.getTime() / 1000),
            status: job.status,
            retry_after_ms: retryAfterMs,
            status_url: `/v1/jobs/${job.id}`,
          },
          202,
        );
      }
      const msg = err instanceof Error ? err.message : "Internal server error";
      return c.json(errorEnvelope(msg, "server_error"), 500);
    }
  },
  // §5.2.4 — map a failed request-body parse to 422 + the OpenAI envelope.
  requestValidationHook as never);

  return app;
}
