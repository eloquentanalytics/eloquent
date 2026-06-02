import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "./types.js";
import type { ModelRegistry } from "./registry.js";
import type { SearchBackend } from "./search/types.js";
import type { RequestContext } from "./observability/context.js";
import type { TraceBuffer } from "./observability/buffer.js";
import { TraceCollector } from "./observability/trace.js";
import {
  detectCapabilities,
  validateCompatibility,
  resolveFlags,
  resolveNeeded,
  IncompatibleRequestError,
} from "./capabilities.js";
import { transformConversation } from "./transform/conversation.js";
import { applySyntheticSearch } from "./search/executor.js";
import { transformRequest } from "./transform/request.js";
import { transformResponse } from "./transform/response.js";
import { mapUpstreamError, UpstreamError } from "./upstream/errors.js";
import type { Logger } from "pino";

// Dynamic imports for Node fs/path to avoid top-level node: protocol issues in tsc
async function writeTraceFile(
  dir: string,
  filename: string,
  trace: unknown,
): Promise<void> {
  const { writeFile, mkdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, filename), JSON.stringify(trace, null, 2));
}

export interface HandlerDeps {
  registry: ModelRegistry;
  searchBackend: SearchBackend;
  litellmBaseUrl: string;
  litellmApiKey: string;
  eloquentApiKey?: string;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  traceBuffer?: TraceBuffer;
  traceDir?: string;
}

export class UnknownModelError extends Error {
  readonly modelId: string;
  constructor(modelId: string) {
    super(`Model not found: ${modelId}`);
    this.name = "UnknownModelError";
    this.modelId = modelId;
  }
}

export class InvalidModelIdError extends Error {
  readonly modelId: string;
  constructor(modelId: string) {
    super(
      `Invalid model ID format: expected {access_technology}::{serving_provider}::{publisher}::{snapshot}, got "${modelId}"`,
    );
    this.name = "InvalidModelIdError";
    this.modelId = modelId;
  }
}

const MODEL_ID_RE = /^[^:]+::[^:]+::[^:]+::.+$/;

export function validateModelIdFormat(modelId: string): void {
  if (!MODEL_ID_RE.test(modelId)) {
    throw new InvalidModelIdError(modelId);
  }
}

/**
 * Validate a request against the model registry: resolve the model,
 * detect requested capabilities, and check compatibility.
 * Throws UnknownModelError or IncompatibleRequestError on failure.
 */
export function validateRequest(
  request: ChatCompletionRequest,
  registry: ModelRegistry,
): void {
  validateModelIdFormat(request.model);
  const profile = registry.resolve(request.model);
  if (!profile) throw new UnknownModelError(request.model);
  const requested = detectCapabilities(request);
  validateCompatibility(requested, profile);
}

export async function handleChatCompletion(
  request: ChatCompletionRequest,
  deps: HandlerDeps,
  ctx?: RequestContext,
): Promise<ChatCompletionResponse> {
  const log = ctx?.logger ?? deps.logger;
  const correlationId = ctx?.correlationId;
  const collector = correlationId
    ? new TraceCollector(correlationId, request)
    : undefined;

  const startTime = Date.now();

  log?.info({
    event: "pipeline.start",
    model: request.model,
    messageCount: request.messages.length,
    hasTools: !!request.tools?.length,
    reasoningEffort: request.reasoning_effort,
  });

  try {
    // 1–3. Validate model + capabilities
    validateRequest(request, deps.registry);

    const profile = deps.registry.resolve(request.model)!;
    const requested = detectCapabilities(request);

    // 4. Resolve native flags
    const native = resolveFlags(profile.native);

    // 5. Resolve needed (synthetic) flags
    const needed = resolveNeeded(requested, native);

    log?.info({
      event: "pipeline.capabilities",
      native,
      requested,
      needed,
    });
    collector?.setCapabilities({ native, requested, needed });

    // 6. Multi-turn conversation rewriting
    let current = transformConversation(request, native, requested);

    // 7. Synthetic search (returns updated request + flags)
    const searchStart = Date.now();
    const searchResult = await applySyntheticSearch(
      current,
      native,
      requested,
      { backend: deps.searchBackend },
    );
    current = searchResult.request;
    const flags = searchResult.flags;

    if (needed.search) {
      log?.info({
        event: "pipeline.search",
        durationMs: Date.now() - searchStart,
      });
    }

    // 8. Transform request (uses flags from search step)
    current = transformRequest(current, native, flags);
    collector?.setTransformedRequest(current);

    // 9. Dispatch to LiteLLM
    const fetchFn = deps.fetchImpl ?? fetch;
    const upstreamUrl =
      deps.litellmBaseUrl.replace(/\/$/, "") + "/v1/chat/completions";

    log?.info({ event: "pipeline.dispatch", upstreamUrl });

    const dispatchStart = Date.now();
    const upstreamRes = await fetchFn(upstreamUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deps.litellmApiKey}`,
      },
      body: JSON.stringify(current),
    });

    if (!upstreamRes.ok) {
      const body = await upstreamRes.text();
      collector?.setUpstreamResponse(upstreamRes.status, body);
      log?.error({
        event: "pipeline.upstream.error",
        status: upstreamRes.status,
        durationMs: Date.now() - dispatchStart,
        errorBody: body.slice(0, 2000),
      });
      const envelope = mapUpstreamError(upstreamRes.status, body);
      throw new UpstreamError(upstreamRes.status, envelope);
    }

    const raw = (await upstreamRes.json()) as ChatCompletionResponse;
    collector?.setUpstreamResponse(upstreamRes.status, raw);

    // 9b. Validate upstream returned at least one choice.
    if (!raw.choices || raw.choices.length === 0) {
      log?.error({
        event: "pipeline.upstream.error",
        status: 200,
        durationMs: Date.now() - dispatchStart,
        errorBody: "empty choices array",
      });
      throw new UpstreamError(400, {
        error: {
          message: "Upstream returned no choices",
          type: "invalid_request_error",
          param: null,
          code: "empty_choices",
        },
      });
    }

    log?.info({
      event: "pipeline.upstream.ok",
      status: upstreamRes.status,
      durationMs: Date.now() - dispatchStart,
      usage: raw.usage,
    });

    // 10. Transform response
    const result = transformResponse(raw, needed);

    log?.info({
      event: "pipeline.complete",
      totalDurationMs: Date.now() - startTime,
      finishReason: result.choices?.[0]?.finish_reason,
    });

    return result;
  } catch (err) {
    log?.error({
      event: "pipeline.error",
      error: err instanceof Error ? err.message : String(err),
      errorName: err instanceof Error ? err.name : "UnknownError",
      totalDurationMs: Date.now() - startTime,
    });

    // Capture failure trace
    if (collector) {
      const trace = collector.toTrace(err);

      // Push to in-memory buffer
      if (deps.traceBuffer) {
        deps.traceBuffer.push(trace);
      }

      // Write to local file (non-blocking, best-effort)
      if (deps.traceDir) {
        const filename = `${trace.timestamp.replace(/[:.]/g, "-")}_${trace.correlationId}.json`;
        writeTraceFile(deps.traceDir, filename, trace).catch(() => {});
      }
    }

    throw err;
  }
}

