import type { ChatCompletionRequest, ChatCompletionResponse } from "../../src/types.js";
import { mapUpstreamError, UpstreamError } from "../../src/upstream/errors.js";

export function getIntegrationConfig() {
  const apiKey = process.env.LITELLM_MASTER_KEY;
  const baseUrl = process.env.LITELLM_BASE_URL;

  if (!apiKey || !baseUrl) {
    throw new Error(
      "Integration tests require LITELLM_BASE_URL and LITELLM_MASTER_KEY in .env.local"
    );
  }

  return { apiKey, baseUrl };
}

export async function sendRequest(
  request: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const { apiKey, baseUrl } = getIntegrationConfig();

  const url = `${baseUrl.replace(/\/$/, "")}/v1/chat/completions`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(request),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new UpstreamError(res.status, mapUpstreamError(res.status, body));
  }

  return (await res.json()) as ChatCompletionResponse;
}
