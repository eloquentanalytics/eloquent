import { describe, it, expect } from "vitest";
import {
  mapUpstreamError,
  UpstreamError,
} from "../../src/upstream/errors.js";
import { assertOpenAIErrorShape } from "../helpers/validators.js";

describe("mapUpstreamError", () => {
  it("faithfully passes through a well-formed upstream envelope (400)", () => {
    const env = mapUpstreamError(400, {
      error: {
        message: "bad model",
        type: "invalid_request_error",
        param: "model",
        code: "model_not_found",
      },
    });
    assertOpenAIErrorShape(env);
    expect(env.error).toEqual({
      message: "bad model",
      type: "invalid_request_error",
      param: "model",
      code: "model_not_found",
    });
  });

  it("accepts a JSON-string body and parses it", () => {
    const env = mapUpstreamError(
      429,
      '{"error":{"message":"rate limited","type":"rate_limit_error","code":"rate_limit_exceeded"}}'
    );
    expect(env.error.type).toBe("rate_limit_error");
    expect(env.error.message).toBe("rate limited");
    expect(env.error.code).toBe("rate_limit_exceeded");
    expect(env.error.param).toBeNull();
  });

  it("falls back to a status-only message when the body is empty", () => {
    const env = mapUpstreamError(429, "");
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("rate_limit_error");
    expect(env.error.message).toBe("Upstream error (status 429)");
    expect(env.error.code).toBeNull();
  });

  it("never surfaces raw HTML bodies in error.message", () => {
    const env = mapUpstreamError(503, "<html><body>nginx</body></html>");
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("server_error");
    expect(env.error.message).not.toContain("<html>");
    expect(env.error.message).not.toContain("nginx");
    expect(env.error.message).toBe("Upstream error (status 503)");
  });

  it("maps 401 → authentication_error", () => {
    expect(mapUpstreamError(401, "").error.type).toBe("authentication_error");
  });

  it("maps 403 → permission_error", () => {
    expect(mapUpstreamError(403, "").error.type).toBe("permission_error");
  });

  it("maps 404 → invalid_request_error", () => {
    expect(mapUpstreamError(404, "").error.type).toBe("invalid_request_error");
  });

  it("maps unknown 4xx → api_error", () => {
    expect(mapUpstreamError(418, "").error.type).toBe("api_error");
  });

  it("maps 5xx range → server_error", () => {
    expect(mapUpstreamError(500, "").error.type).toBe("server_error");
    expect(mapUpstreamError(502, "").error.type).toBe("server_error");
    expect(mapUpstreamError(599, "").error.type).toBe("server_error");
  });

  it("sanitises an upstream body that is not an object", () => {
    expect(mapUpstreamError(500, 42).error.message).toBe(
      "Upstream error (status 500)"
    );
    expect(mapUpstreamError(500, null).error.message).toBe(
      "Upstream error (status 500)"
    );
    expect(mapUpstreamError(500, undefined).error.message).toBe(
      "Upstream error (status 500)"
    );
  });

  it("ignores non-string message/type in a malformed upstream object", () => {
    const env = mapUpstreamError(400, {
      error: { message: 42, type: null, code: [] },
    });
    expect(env.error.message).toBe("Upstream error (status 400)");
    expect(env.error.type).toBe("invalid_request_error");
    expect(env.error.code).toBeNull();
  });
});

/**
 * Production error bodies — derived from 302 failures across 20 polls
 * observed by a client (2026-04-28). These test that LiteLLM-shaped error
 * envelopes from real provider failures map correctly.
 */
describe("mapUpstreamError — production error shapes", () => {
  it("maps LiteLLM AuthenticationError (Perplexity) from 401", () => {
    const env = mapUpstreamError(401, {
      error: {
        message:
          "AuthenticationError: PerplexityException - Invalid API key provided",
        type: "authentication_error",
        param: null,
        code: null,
      },
    });
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("authentication_error");
    expect(env.error.message).toContain("Invalid API key");
  });

  it("maps LiteLLM AuthenticationError (Nvidia NIM) from 401", () => {
    const env = mapUpstreamError(401, {
      error: {
        message:
          "AuthenticationError: Nvidia_nimException - Error code: 401",
        type: "authentication_error",
        param: null,
        code: null,
      },
    });
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("authentication_error");
    expect(env.error.message).toContain("401");
  });

  it("maps LiteLLM DeepSeek auth failure wrapped as 400", () => {
    // DeepSeek auth failures come through as 400 BadRequestError in LiteLLM
    const env = mapUpstreamError(400, {
      error: {
        message:
          'DeepseekException - {"error":{"message":"Authentication Fails, Your API key is invalid.","type":"authentication_error"}}',
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    });
    assertOpenAIErrorShape(env);
    // LiteLLM sends this as 400 so the type comes from the upstream envelope
    expect(env.error.type).toBe("invalid_request_error");
    expect(env.error.message).toContain("Authentication Fails");
  });

  it("maps LiteLLM NotFoundError (OpenRouter stale endpoint) from 404", () => {
    const env = mapUpstreamError(404, {
      error: {
        message:
          "NotFoundError: OpenrouterException - No endpoints found for model openrouter/google/gemma-3-27b-it:free",
        type: "invalid_request_error",
        param: "model",
        code: "model_not_found",
      },
    });
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("invalid_request_error");
    expect(env.error.message).toContain("No endpoints found");
    expect(env.error.code).toBe("model_not_found");
    expect(env.error.param).toBe("model");
  });

  it("maps LiteLLM BadRequestError (missing tool function.name) from 400", () => {
    // This is the exact error envelope LiteLLM produces when OpenAI rejects
    // a request because tools[0].function.name is missing.
    const env = mapUpstreamError(400, {
      error: {
        message:
          "litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    });
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("invalid_request_error");
    expect(env.error.message).toContain("tools[0].function.name");
  });

  it("maps LiteLLM 401 with JSON-string body", () => {
    // Some LiteLLM deployments return the error as a raw JSON string
    const env = mapUpstreamError(
      401,
      '{"error":{"message":"AuthenticationError: PerplexityException - Invalid API key provided","type":"authentication_error"}}'
    );
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("authentication_error");
    expect(env.error.message).toContain("Invalid API key");
  });

  it("maps LiteLLM 404 with JSON-string body", () => {
    const env = mapUpstreamError(
      404,
      '{"error":{"message":"No endpoints found for model openrouter/nvidia/nemotron-nano-9b-v2:free","type":"invalid_request_error","code":"model_not_found","param":"model"}}'
    );
    assertOpenAIErrorShape(env);
    expect(env.error.type).toBe("invalid_request_error");
    expect(env.error.code).toBe("model_not_found");
  });
});

describe("UpstreamError", () => {
  it("carries status and envelope", () => {
    const env = mapUpstreamError(400, { error: { message: "x", type: "y" } });
    const err = new UpstreamError(400, env);
    expect(err.status).toBe(400);
    expect(err.envelope).toBe(env);
    expect(err.message).toBe("x");
    expect(err.name).toBe("UpstreamError");
  });

  it("is an instance of Error", () => {
    const env = mapUpstreamError(500, "");
    const err = new UpstreamError(500, env);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(UpstreamError);
  });
});
