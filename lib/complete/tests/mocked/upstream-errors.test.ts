import { describe, it, expect, afterEach } from "vitest";
import { sendRequest } from "../helpers/integration.js";
import { mockLitellm, type MockLitellmHandle } from "./helpers/mock-litellm.js";
import { assertOpenAIErrorShape } from "../helpers/validators.js";
import { upstreamError400 } from "../fixtures/responses/native/upstream-error-400.js";
import { upstreamError401, upstreamErrorDeepseekAuth } from "../fixtures/responses/native/upstream-error-401.js";
import { upstreamError404 } from "../fixtures/responses/native/upstream-error-404.js";
import { upstreamError429 } from "../fixtures/responses/native/upstream-error-429.js";
import { upstreamError500 } from "../fixtures/responses/native/upstream-error-500.js";
import { UpstreamError } from "../../src/upstream/errors.js";
import type { ChatCompletionRequest } from "../../src/types.js";

const ENV = {
  LITELLM_BASE_URL: "https://litellm.test.local",
  LITELLM_MASTER_KEY: "sk-test-mock",
};

const baseRequest: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "go" }],
};

function setEnv(): void {
  process.env.LITELLM_BASE_URL = ENV.LITELLM_BASE_URL;
  process.env.LITELLM_MASTER_KEY = ENV.LITELLM_MASTER_KEY;
}

let installed: MockLitellmHandle | undefined;

afterEach(() => {
  installed?.restore();
  installed = undefined;
});

async function expectUpstreamError(
  request: ChatCompletionRequest
): Promise<UpstreamError> {
  try {
    await sendRequest(request);
  } catch (err) {
    if (err instanceof UpstreamError) return err;
    throw err;
  }
  throw new Error("sendRequest did not throw");
}

describe("mocked LiteLLM — upstream error mapping (G12)", () => {
  it("upstream 400 → OpenAI invalid_request_error envelope", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamError400.status,
      response: upstreamError400.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(400);
    assertOpenAIErrorShape(err.envelope);
    expect(err.envelope.error.type).toBe("invalid_request_error");
    expect(err.envelope.error.code).toBe("model_not_found");
    expect(err.envelope.error.param).toBe("model");
    expect(err.envelope.error.message).toBe(upstreamError400.body.error.message);
  });

  it("upstream 429 → OpenAI rate_limit_error envelope", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamError429.status,
      response: upstreamError429.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(429);
    assertOpenAIErrorShape(err.envelope);
    expect(err.envelope.error.type).toBe("rate_limit_error");
    expect(err.envelope.error.code).toBe("rate_limit_exceeded");
    expect(err.envelope.error.message).toBe(upstreamError429.body.error.message);
  });

  it("upstream 500 → OpenAI server_error envelope", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamError500.status,
      response: upstreamError500.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(500);
    assertOpenAIErrorShape(err.envelope);
    expect(err.envelope.error.type).toBe("server_error");
    expect(err.envelope.error.code).toBe("internal_error");
    expect(err.envelope.error.message).toBe(upstreamError500.body.error.message);
  });
});

/**
 * Production error categories — derived from 302 failures across 20 polls
 * observed by a client (2026-04-28). These verify that production-shaped
 * LiteLLM error envelopes propagate correctly through the mocked pipeline.
 */
describe("mocked LiteLLM — production error categories", () => {
  it("upstream 401 (Perplexity auth failure) → authentication_error envelope", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamError401.status,
      response: upstreamError401.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(401);
    assertOpenAIErrorShape(err.envelope);
    expect(err.envelope.error.type).toBe("authentication_error");
    expect(err.envelope.error.message).toContain("Invalid API key");
  });

  it("upstream 400 (DeepSeek auth wrapped as BadRequest) preserves message", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamErrorDeepseekAuth.status,
      response: upstreamErrorDeepseekAuth.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(400);
    assertOpenAIErrorShape(err.envelope);
    // LiteLLM wraps DeepSeek auth as 400, so the type follows the status
    expect(err.envelope.error.type).toBe("invalid_request_error");
    expect(err.envelope.error.message).toContain("Authentication Fails");
  });

  it("upstream 404 (OpenRouter stale endpoint) → invalid_request_error with model_not_found code", async () => {
    setEnv();
    installed = mockLitellm({
      status: upstreamError404.status,
      response: upstreamError404.body,
    });

    const err = await expectUpstreamError(baseRequest);
    expect(err.status).toBe(404);
    assertOpenAIErrorShape(err.envelope);
    expect(err.envelope.error.type).toBe("invalid_request_error");
    expect(err.envelope.error.code).toBe("model_not_found");
    expect(err.envelope.error.message).toContain("No endpoints found");
  });
});
