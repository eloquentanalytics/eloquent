/**
 * Upstream error mapping (G12).
 *
 * Canonicalises upstream HTTP failures from LiteLLM (or any OpenAI-compatible
 * backend) into the OpenAI error envelope shape — `{ error: { message, type,
 * param?, code? } }` — so that ingress can stream the same object back to the
 * caller without having to re-format per-status.
 *
 * Rationale and status→type table: see `dev/PLAN-DEFERRED-TESTS.md` Track C.
 */

export interface OpenAIErrorEnvelope {
  error: {
    message: string;
    type: string;
    param?: string | null;
    code?: string | null;
  };
}

/**
 * Thrown by dispatch code on a non-2xx upstream response. Carries the
 * canonicalised envelope so ingress can serialise it verbatim and the
 * original HTTP status for header-driven policy (retry, circuit-breaker).
 */
export class UpstreamError extends Error {
  readonly status: number;
  readonly envelope: OpenAIErrorEnvelope;

  constructor(status: number, envelope: OpenAIErrorEnvelope) {
    super(envelope.error.message);
    this.name = "UpstreamError";
    this.status = status;
    this.envelope = envelope;
  }
}

/**
 * Map an upstream `(status, body)` pair to the canonical OpenAI error
 * envelope. The body may be a parsed object, a JSON string, or arbitrary
 * bytes (e.g. an HTML gateway page) — in the last case we drop the body
 * on the floor and synthesise a status-only fallback message. Raw upstream
 * bytes are never surfaced in `error.message` to avoid leaking provider-
 * specific PII or HTML noise.
 */
export function mapUpstreamError(
  status: number,
  body: unknown
): OpenAIErrorEnvelope {
  const upstream = parseUpstream(body);
  const type = statusToType(status);

  return {
    error: {
      message: upstream.message ?? `Upstream error (status ${status})`,
      type: upstream.type ?? type,
      param: upstream.param ?? null,
      code: upstream.code ?? null,
    },
  };
}

function statusToType(status: number): string {
  if (status === 400) return "invalid_request_error";
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "invalid_request_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500 && status < 600) return "server_error";
  return "api_error";
}

type ParsedError = Partial<OpenAIErrorEnvelope["error"]>;

function parseUpstream(body: unknown): ParsedError {
  if (body === null || body === undefined) return {};
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (trimmed.length === 0) return {};
    try {
      return parseUpstream(JSON.parse(trimmed));
    } catch {
      return {};
    }
  }
  if (typeof body !== "object") return {};

  const obj = body as Record<string, unknown>;
  const errObj = obj.error;
  if (!errObj || typeof errObj !== "object") return {};

  const e = errObj as Record<string, unknown>;
  const result: ParsedError = {};
  if (typeof e.message === "string" && e.message.length > 0)
    result.message = e.message;
  if (typeof e.type === "string" && e.type.length > 0) result.type = e.type;
  if (typeof e.param === "string") result.param = e.param;
  if (typeof e.code === "string") result.code = e.code;
  return result;
}
