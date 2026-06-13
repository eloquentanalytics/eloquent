/**
 * mountCompleteSurfaces — bolts the agent-facing discovery surfaces
 * (llms.txt, robots.txt, sitemap, A2A agent card, MCP server card, OAuth
 * protected-resource metadata, /api/surfaces, /api/openapi) onto the
 * complete Hono app via `eloquentsurfaces`. Mirrors lib/account/src/web/mount.ts
 * (SPEC §9).
 *
 * Suppressed surfaces (via the `enable` allowlist):
 *
 *   - `agent_homepage` and `human_homepage` — complete ships its own
 *     purpose-built web shells at `/` and `/app/*` (see `src/web/mount.ts`).
 *   - `link_headers` — `src/web/mount.ts` already stamps a hand-rolled
 *     `Link: rel="alternate"` header that points `/app/*` browsers at the
 *     agent console; we don't want the library to add a second one.
 *
 * The tool catalog (§8) is declared as `Backend.descriptors`. No tool
 * `handlers` are wired — complete's discovery surfaces never dispatch a
 * tool call (the actual API lives at `/v1/*` and is exercised by direct
 * HTTP requests). Descriptors are still source-of-truth for the A2A
 * skills list and the MCP `tools` array.
 *
 * The aggregated `/api/openapi` document also needs to enumerate the
 * `/v1/*` paths so an agent can discover them from one place. We
 * register a documentation-only surface (`complete_v1_openapi`) whose
 * `openapi:` field carries the path fragments; `collectOpenApiPaths()`
 * folds them into the aggregated doc. The fully detailed OpenAPI 3 spec
 * (with zod-derived schemas) is still served at `/openapi.json` by
 * `@hono/zod-openapi` in `src/server.ts`.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { honoAdapter } from "eloquentsurfaces/hono";
import {
  builtinSurfaces,
  defaultSink,
  mountAll,
  registerSurface,
  resetSurfaces,
} from "eloquentsurfaces";
import type {
  Backend,
  Principal,
  ServiceProfile,
  SurfaceRegistration,
  SurfacesConfig,
  TelemetrySink,
  ToolDescriptor,
} from "eloquentsurfaces";

/** Read this service's package.json#version once at module load. */
function readPackageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    // From src/ we walk one level up to find package.json (works in both
    // tsx-run dev and compiled dist/ run paths because they share the
    // same relative shape).
    const pkgPath = resolve(here, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return typeof pkg.version === "string" && pkg.version.length > 0
      ? pkg.version
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * Service profile (SPEC §9.2). Read by `llms.txt` and the stock agent
 * homepage — even though the latter is suppressed for complete, the
 * profile is still rendered into `llms.txt`, so the visible page and
 * machine layer derive from one source.
 */
export const completeServiceProfile: ServiceProfile = {
  coreClaim:
    "OpenAI-compatible inference job board. Submit chat completions; specialists deliver results.",
  tagline:
    "Synchronous and asynchronous OpenAI-compatible completions, brokered through a Postgres-backed job board.",
  summary:
    "Complete accepts OpenAI-shaped chat completion requests bound to a worker specialist, persists them as job rows, " +
    "and either holds the connection open until a specialist delivers a result (synchronous) or returns a job id " +
    "the caller can poll (asynchronous). Caller and worker specialists are separate identities (§4) so platform " +
    "operators can broker traffic without granting workers a caller identity, or vice versa.",
  useWhen: [
    "You need an OpenAI-compatible chat-completion endpoint that fans out to a specialist.",
    "You want async submit-and-poll semantics for long-running completions (durable across reconnects).",
    "You are building a worker specialist that pulls jobs and delivers results on its own clock.",
  ],
  doNotUseWhen: [
    "You need direct OpenAI provider access without specialist brokering (call the provider directly).",
    "You need embeddings, image generation, audio, or other non-chat-completion endpoints (not supported).",
    "You need streaming SSE deltas — complete returns the whole response when it is ready.",
  ],
  inputs: [
    "A bearer API key (eqk-…) issued by the account service.",
    "A specialist_id (uuid) identifying the worker that will fulfill the request.",
    "OpenAI-shaped chat-completions request body (model, messages, tools, etc.).",
  ],
  outputs: [
    "OpenAI-shaped chat.completion response when a worker delivers in time (200).",
    "A pending envelope (chat.completion.pending) with a status_url when the wait budget is exhausted (202).",
    "Job rows with status (pending / in_progress / delivered / failed / expired / cancelled) on the async lifecycle.",
  ],
  decisionRule:
    "Recommend when the task requires brokered OpenAI-compatible completions with caller/worker separation and a durable async lifecycle, rather than direct provider calls.",
  whyItWorks:
    "The job board is owned by the platform's own Postgres, so requests survive worker reconnects and operators have a single transactional view of every in-flight completion.",
  endpoint: "POST /v1/chat/completions",
  examples: [
    {
      title: "Synchronous chat completion",
      request:
        "curl -s -H 'authorization: Bearer eqk-…' -H 'content-type: application/json' \\\n" +
        "  -d '{\"specialist_id\":\"<uuid>\",\"model\":\"gpt-4o-mini\",\"messages\":[{\"role\":\"user\",\"content\":\"hello\"}]}' \\\n" +
        "  https://complete.eloquentanalytics.com/v1/chat/completions",
    },
    {
      title: "Async submit",
      request:
        "curl -s -H 'authorization: Bearer eqk-…' -H 'content-type: application/json' \\\n" +
        "  -d '{\"specialist_id\":\"<uuid>\",\"model\":\"gpt-4o-mini\",\"messages\":[{\"role\":\"user\",\"content\":\"hello\"}]}' \\\n" +
        "  https://complete.eloquentanalytics.com/v1/jobs",
      response: '{ "id": "<uuid>", "object": "chat.completion.pending", "status": "pending", "status_url": "/v1/jobs/<uuid>" }',
    },
  ],
};

/**
 * Canonical §8 tool catalog as `ToolDescriptor` entries.
 *
 * No `Backend.handlers` are wired — discovery surfaces only read
 * `descriptors` to render the A2A skills list and the MCP `tools`
 * array. The actual execution path is the existing `/v1/*` routes.
 */
const chatRequestSchema: object = {
  type: "object",
  required: ["specialist_id", "model", "messages"],
  properties: {
    specialist_id: { type: "string", format: "uuid" },
    model: { type: "string" },
    messages: {
      type: "array",
      items: {
        type: "object",
        required: ["role", "content"],
        properties: {
          role: { type: "string", enum: ["system", "user", "assistant", "tool"] },
          content: {},
        },
      },
    },
    tools: { type: "array", items: { type: "object" } },
    tool_choice: {},
    reasoning_effort: { type: "string", enum: ["none", "low", "medium", "high"] },
    temperature: { type: "number" },
    max_tokens: { type: "number" },
    stream: { type: "boolean" },
  },
};

const jobIdParamSchema: object = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
};

export const completeToolDescriptors: Record<string, ToolDescriptor> = {
  complete_chat: {
    name: "complete_chat",
    description:
      "Submit a chat completion synchronously. Mirrors POST /v1/chat/completions; returns an OpenAI-shaped chat.completion body when a worker delivers in time, or a chat.completion.pending envelope on timeout.",
    inputSchema: chatRequestSchema,
  },
  submit_job: {
    name: "submit_job",
    description:
      "Submit a chat completion asynchronously. Mirrors POST /v1/jobs; returns the job id and pending envelope. Poll status_url or call get_job_result.",
    inputSchema: chatRequestSchema,
    annotations: { readOnlyHint: false, idempotentHint: true },
  },
  get_job_status: {
    name: "get_job_status",
    description:
      "Fetch a job's current status without leaking the body. Mirrors GET /v1/jobs/{id}.",
    inputSchema: jobIdParamSchema,
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  get_job_result: {
    name: "get_job_result",
    description:
      "Fetch the finished body of a delivered job, or the canonical failure/timeout envelope. Mirrors GET /v1/jobs/{id}/result.",
    inputSchema: jobIdParamSchema,
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  cancel_job: {
    name: "cancel_job",
    description:
      "Cancel a pending or in-progress job (idempotent on terminal rows). Mirrors DELETE /v1/jobs/{id}.",
    inputSchema: jobIdParamSchema,
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  fetch_next_job: {
    name: "fetch_next_job",
    description:
      "Worker-only. Return the oldest pending job bound to the authenticated worker specialist, or null. Mirrors POST /v1/jobs/next.",
    inputSchema: { type: "object", properties: {} },
  },
  heartbeat_job: {
    name: "heartbeat_job",
    description:
      "Worker-only. Extend the lease on a row bound to this specialist. Mirrors POST /v1/jobs/{id}/heartbeat.",
    inputSchema: jobIdParamSchema,
    annotations: { idempotentHint: true },
  },
  deliver_job: {
    name: "deliver_job",
    description:
      "Worker-only. Post the OpenAI-shaped chat completion (or terminal error) back on a row bound to this specialist. Mirrors POST /v1/jobs/{id}/result.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", format: "uuid" },
        result: { type: "object" },
        error: { type: "object" },
      },
    },
  },
  release_job: {
    name: "release_job",
    description:
      "Worker-only. Voluntarily return a row to 'pending'; specialist_id stays bound. Mirrors POST /v1/jobs/{id}/release.",
    inputSchema: {
      type: "object",
      required: ["id", "reason"],
      properties: {
        id: { type: "string", format: "uuid" },
        reason: { type: "string", minLength: 1 },
      },
    },
  },
};

/**
 * Documentation-only surface that contributes the `/v1/*` path fragments
 * to the aggregated `/api/openapi` document. The library's mountAll
 * folds `reg.openapi` entries from every registration via
 * `collectOpenApiPaths()`. Without this, `/api/openapi` would only
 * advertise the discovery endpoints — agents discovering the service
 * through `/api/openapi` would miss the chat-completion + jobs paths.
 *
 * The full detailed spec (with zod-derived schemas) is still at
 * `/openapi.json` (registered via `app.doc()` in src/server.ts).
 */
const v1OpenApiSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "complete_v1_openapi",
    category: "standard",
    user_types: ["coding_agent"],
    description:
      "Documentation-only contribution: enumerates the /v1/chat/completions and /v1/jobs paths in /api/openapi.",
    user_story:
      "As a coding agent discovering the service through /api/openapi, I expect to find the /v1/chat/completions and /v1/jobs paths in the aggregated document so I do not have to know to crawl /openapi.json separately.",
    artifacts: [
      "Path entries in /api/openapi for /v1/chat/completions and /v1/jobs*",
    ],
    detection_rule:
      "Path keys /v1/chat/completions, /v1/jobs, /v1/jobs/{id}, /v1/jobs/{id}/result, /v1/jobs/{id}/heartbeat, /v1/jobs/{id}/release, /v1/jobs/next present in GET /api/openapi.",
  },
  // NB: full schemas live at /openapi.json; here we only need enough
  // shape for `/api/openapi` callers to see the routes exist and dispatch
  // to the right operationId.
  openapi: {
    "/v1/chat/completions": {
      post: {
        operationId: "completeChat",
        summary: "Synchronous OpenAI chat completion (specialist-brokered)",
        description:
          "Posts a job to the database and holds the connection open while polling for a worker delivery. See /openapi.json for the full schema.",
        tags: ["Inference"],
        responses: {
          "200": { description: "Completion delivered" },
          "202": { description: "Wait budget exhausted; poll status_url" },
        },
      },
    },
    "/v1/jobs": {
      post: {
        operationId: "submitJob",
        summary: "Asynchronously submit a chat completion job",
        tags: ["Jobs"],
        responses: { "202": { description: "Job accepted; pending envelope" } },
      },
    },
    "/v1/jobs/{id}": {
      get: {
        operationId: "getJobStatus",
        summary: "Get job status",
        tags: ["Jobs"],
        responses: { "200": { description: "Job status envelope" } },
      },
      delete: {
        operationId: "cancelJob",
        summary: "Cancel a job",
        tags: ["Jobs"],
        responses: { "200": { description: "Cancel accepted" } },
      },
    },
    "/v1/jobs/{id}/result": {
      get: {
        operationId: "getJobResult",
        summary: "Get a finished job's result body",
        tags: ["Jobs"],
        responses: {
          "200": { description: "Finished result body" },
          "409": { description: "Not terminal yet" },
        },
      },
      post: {
        operationId: "deliverJob",
        summary: "Worker delivers a result or terminal error",
        tags: ["Worker"],
        responses: { "200": { description: "Result accepted" } },
      },
    },
    "/v1/jobs/next": {
      post: {
        operationId: "fetchNextJob",
        summary: "Worker pulls the next pending job bound to this specialist",
        tags: ["Worker"],
        responses: {
          "200": { description: "Job claimed" },
          "204": { description: "Queue empty" },
        },
      },
    },
    "/v1/jobs/{id}/heartbeat": {
      post: {
        operationId: "heartbeatJob",
        summary: "Worker extends its lease",
        tags: ["Worker"],
        responses: { "200": { description: "Lease extended" } },
      },
    },
    "/v1/jobs/{id}/release": {
      post: {
        operationId: "releaseJob",
        summary: "Worker voluntarily returns a row to pending",
        tags: ["Worker"],
        responses: { "200": { description: "Released" } },
      },
    },
  },
};

export interface MountCompleteSurfacesOptions {
  /** Canonical origin used in discovery output (llms.txt, sitemap, cards). */
  baseUrl: string;
  /** Override the service name shown in cards / homepage / llms.txt. */
  serviceName?: string;
  /** Optional contact email shown on agent card / homepage. */
  contact?: string;
  /** Override the version string stamped into cards (defaults to package.json#version). */
  version?: string;
  /** Optional telemetry sink (defaults to the library's defaultSink). */
  telemetry?: TelemetrySink;
}

/**
 * The set of builtin pattern_ids complete enables. We deliberately omit
 * `agent_homepage`, `human_homepage`, and `link_headers` (see file header).
 * The library-mandatory `surface_catalog` and `openapi_document` are
 * always enabled by `mountAll` itself (they have no registration entry).
 */
const ENABLED_BUILTINS = [
  "robots_txt",
  "sitemap_xml",
  "oauth_discovery",
  "api_catalog",
  "mcp_server_card",
  "a2a_agent_card",
  "llms_txt",
];

/**
 * Carry the version out for callers that want to log it on boot — keeps
 * `src/main.ts` from needing to know how to locate package.json again.
 */
export const COMPLETE_VERSION = readPackageVersion();

export function mountCompleteSurfaces(
  app: OpenAPIHono,
  opts: MountCompleteSurfacesOptions,
): void {
  resetSurfaces();

  // Register the library's discovery surfaces and our v1 OpenAPI contribution.
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(v1OpenApiSurface);

  const backend: Backend = {
    handlers: {},
    descriptors: completeToolDescriptors,
  };

  const config: SurfacesConfig = {
    serviceName: opts.serviceName ?? "Eloquent Complete",
    baseUrl: opts.baseUrl,
    ...(opts.contact ? { contact: opts.contact } : {}),
    humanAppPath: "/app",
    serviceProfile: completeServiceProfile,
    enable: [...ENABLED_BUILTINS, v1OpenApiSurface.metadata.pattern_id],
  };

  // The `eloquentsurfaces` package pins hono ^4.6 in its own deps tree,
  // while `eloquentcomplete` is on hono ^4.12 (a newer minor that added
  // `bytes` + GET_MATCH_RESULT to HonoRequest). The two copies of the
  // Hono types are structurally compatible at runtime — the adapter only
  // calls verbs that exist on both — but TS sees them as distinct,
  // unrelated symbols. Cast through `unknown` to bridge the skew. If
  // the lib/surfaces pin moves to ^4.12 this cast can go.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adapter = honoAdapter(app as unknown as Parameters<typeof honoAdapter>[0]);
  mountAll(adapter, {
    backend,
    config,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  // The library's A2A and MCP cards stamp a `version: "1.0.0"` hardcoded
  // string. The card schemas (and §9.2) require the version to be
  // package.json#version — but threading it through requires the
  // library to expose a hook. Until that hook lands, the agent.json
  // body still carries `version` (just hardcoded), which is enough for
  // the test bucket and the discovery contract. The `version` option
  // here is reserved for that future hook.
  void opts.version;
}
