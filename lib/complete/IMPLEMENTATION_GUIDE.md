# Implementation Guide

EloquentComplete sits in front of multiple AI providers and presents a single OpenAI-compatible API. Any SDK that targets the OpenAI API works with a change to the base URL and API key.

The service handles capability differences between providers so your application does not have to. You can request function calling, reasoning, or web search from any model, and the service will either pass the request through natively or synthesize the capability on your behalf. This is the key design point: your client code should not branch based on whether a model "supports" a given capability. The service takes care of it.

The full OpenAPI spec is at `https://complete.eloquentanalytics.com/openapi.json`.


## Authentication

All `/v1/*` endpoints require a bearer token passed as the API key. Eloquent Complete API keys are always prefixed with `eqk-`.

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://complete.eloquentanalytics.com/v1/queue",
    api_key="eqk-your-api-key",
)
```

```typescript
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://complete.eloquentanalytics.com/v1/queue",
  apiKey: "eqk-your-api-key",
});
```

Note the base URL ends with `/v1/queue`. The OpenAI SDK appends `/chat/completions` automatically, so this directs all requests to the async queue endpoint at `POST /v1/queue/chat/completions`. One key covers all endpoints. There are no per-model or per-capability keys.

### Key issuance

When `REDIS_URL` is configured, you can mint additional API keys (all prefixed with `eqk-`) without restarting the service. The env `ELOQUENT_API_KEY` remains the **master** key: it still works for all `/v1/*` traffic and is required to call the admin key APIs.

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/v1/admin/keys` | POST | Issue a key. Optional body `{ "label": "..." }`. Response includes the plaintext `key` **once** plus `id`, `label`, `createdAt`. |
| `/v1/admin/keys` | GET | List metadata only (`id`, `label`, `createdAt`, `lastUsedAt`, `revoked`). Never returns secrets or hashes. |
| `/v1/admin/keys/{id}` | DELETE | Revoke a key (idempotent). |

All admin routes require `Authorization: Bearer <master ELOQUENT_API_KEY>`. Without a configured key store, these endpoints return 503.

Issued keys work like the master key for `/v1/*` (including rate-limit bypass). Revoked or unknown keys are rejected with 401.

**Storage.** Keys are stored as SHA-256 hashes (never plaintext). Production stores them in the shared `eloquent` Postgres database, in `account.api_keys`. Complete reads keys from there directly under a documented cross-schema exception and delegates writes to the account service over HTTP. Validation is served through a short in-memory cache (default 60s, `KEY_CACHE_TTL_MS`), so revoking a key takes effect immediately on the issuing instance and within the TTL elsewhere.


## Capabilities

The service normalizes three capabilities across every model in the registry. You request them through the standard OpenAI parameters. When the underlying provider supports a capability natively, the service passes the request through unchanged. When it does not, the service synthesizes the capability using prompt engineering and response parsing, then returns the result in the same OpenAI-standard format.

Your client code should not filter or select models based on whether they natively support a capability. If your application needs web search, you do not need to find a model with native search support (like Perplexity's Sonar). You can use gpt-4o, Claude, Gemini, or any other model in the registry and pass `web_search_options` in the request. The service will run the search, inject the results into the model's context, and return a grounded answer. The same applies to function calling and reasoning. Pick the model that fits your quality, cost, and latency requirements, then request whatever capabilities you need. The service fills in the gaps.

### Function calling

Pass `tools` in the request body with standard OpenAI function definitions. The response will contain `tool_calls` on the assistant message regardless of whether the model handles tools natively.

```python
response = client.chat.completions.create(
    model="direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    messages=[{"role": "user", "content": "What is the capital of France?"}],
    tools=[{
        "type": "function",
        "function": {
            "name": "get_capital",
            "description": "Returns the capital of a country",
            "parameters": {
                "type": "object",
                "properties": {
                    "country": {"type": "string"}
                },
                "required": ["country"],
            },
        },
    }],
)

tool_call = response.choices[0].message.tool_calls[0]
print(tool_call.function.name)       # "get_capital"
print(tool_call.function.arguments)  # '{"country": "France"}'
```

### Reasoning

Pass `reasoning_effort` to request chain-of-thought reasoning. The model's internal reasoning appears in `reasoning_content` on the response message, separate from the final answer in `content`. For models that reason natively (o3, o4-mini, DeepSeek-R1), the service passes through their native reasoning tokens. For others, it prompts the model to produce `<thinking>` blocks and lifts them into the same field.

```python
response = client.chat.completions.create(
    model="direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    messages=[{"role": "user", "content": "Explain why the sky is blue."}],
    reasoning_effort="medium",
)

print(response.choices[0].message.reasoning_content)  # chain-of-thought
print(response.choices[0].message.content)             # final answer
```

### Web search

Pass `web_search_options` to ground the model's response in live search results. The service runs the search (via Brave), injects the results into the context, and returns the answer. The model does not need to support search natively.

```python
response = client.chat.completions.create(
    model="direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    messages=[{"role": "user", "content": "What was the weather in Paris yesterday?"}],
    web_search_options={"search_context_size": "medium"},
)

print(response.choices[0].message.content)
```

### Combining capabilities

All three can be used in a single request. For example, you can ask a model to search the web, reason about the results, and return a structured tool call.

```python
response = client.chat.completions.create(
    model="direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    messages=[{
        "role": "user",
        "content": "Find the current temperature in Tokyo and report it.",
    }],
    tools=[{
        "type": "function",
        "function": {
            "name": "report_temperature",
            "description": "Report the temperature in a city",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {"type": "string"},
                    "temperature_c": {"type": "integer"},
                },
                "required": ["city", "temperature_c"],
            },
        },
    }],
    web_search_options={"search_context_size": "medium"},
    reasoning_effort="low",
)
```


## Submitting Requests

The queue accepts the same request body as the standard OpenAI chat completions API. When you call `client.chat.completions.create(...)`, the SDK posts to `POST /v1/queue/chat/completions`.

The response comes back immediately with HTTP 202. The SDK parses it as a chat completion, but the content is a placeholder. What matters is the `id` field, which is the job ID you use to poll for the result.

```python
enqueue_response = client.chat.completions.create(
    model="direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    messages=[{"role": "user", "content": "Summarize the latest AI research."}],
    web_search_options={"search_context_size": "medium"},
)

job_id = enqueue_response.id
```

The raw 202 body:

```json
{
  "id": "job_abc123",
  "object": "chat.completion.queued",
  "created": 1713900000,
  "model": "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
  "status_url": "/v1/queue/status/job_abc123",
  "choices": [{
    "index": 0,
    "message": {"role": "assistant", "content": "Request queued."},
    "finish_reason": "queued"
  }]
}
```


## Polling for Results

Poll `GET /v1/queue/status/{job_id}` until the job resolves. A 200 means the job completed and the body is a standard chat completion response, identical to what the synchronous endpoint would return. A 422 means the job failed permanently.

```python
import time
import requests

base = "https://complete.eloquentanalytics.com"
headers = {"Authorization": "Bearer eqk-your-api-key"}

while True:
    r = requests.get(f"{base}/v1/queue/status/{job_id}", headers=headers)

    if r.status_code == 200:
        result = r.json()
        print(result["choices"][0]["message"]["content"])
        break

    if r.status_code == 422:
        error = r.json()
        print(f'Error: {error["error"]["message"]}')
        break

    if r.status_code == 202:
        status = r.json()
        print(f'Attempt {status["attempts"]}/{status["max_attempts"]}')

    time.sleep(2)
```

The queue retries failed upstream calls with exponential backoff, up to 10 attempts. Jobs are retained for 24 hours after completion.

Status codes from the polling endpoint:

- 200 means the job completed successfully; the body is the chat completion response
- 202 means the job is still pending or processing; the body includes `status`, `attempts`, and `max_attempts`
- 404 means the job ID was not found or has expired
- 422 means the job failed after exhausting all retries; the body is an error envelope
- 503 means the queue service is unavailable


## Retrieving Available Models

`GET /v1/models` returns every model managed by the Eloquent Registry. Use the `model_name` field from this response as the `model` parameter in your requests.

```python
import requests

resp = requests.get(
    "https://complete.eloquentanalytics.com/v1/models",
    headers={"Authorization": "Bearer eqk-your-api-key"},
)
models = resp.json()

for entry in models["data"]:
    info = entry["model_info"]
    print(entry["model_name"])
    print(f'  provider:    {info.get("publisher_id")}')
    print(f'  family:      {info.get("model_family_id")}')
    print(f'  tags:        {info.get("tags")}')
    print(f'  arch:        {info.get("architecture_group_id")}')
    print(f'  context:     {info.get("max_input_tokens")} in / {info.get("max_output_tokens")} out')
    print(f'  input cost:  ${info.get("input_cost_per_token", 0) * 1_000_000:.2f}/M tokens')
    print(f'  output cost: ${info.get("output_cost_per_token", 0) * 1_000_000:.2f}/M tokens')
    print(f'  latency:     {info.get("median_latency_ms")} ms')
```

The `model_info` object includes identity, pricing, context window sizes, rate limits, and latency metrics. Capability flags are deliberately omitted from this response. Since the service synthesizes tools, reasoning, and search for any model, exposing native capability flags would suggest that clients should filter by them. They should not. Pick models based on cost, context window, latency, and quality.

Response shape:

```json
{
  "object": "list",
  "schema_setting_name": "model_info_schema",
  "data": [
    {
      "model_name": "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
      "model_info": {
        "id": "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
        "publisher_id": "openai",
        "model_alias_id": "gpt-4.1-nano",
        "snapshot_model_id": "gpt-4.1-nano-2025-04-14",
        "canonical_snapshot_name": "gpt-4.1-nano-2025-04-14",
        "model_family_id": "gpt_4_1_nano",
        "mode": "chat",
        "architecture_group_id": "ADG-01",
        "tags": "generalist long_context efficient",
        "max_input_tokens": 1047576,
        "max_output_tokens": 32768,
        "input_cost_per_token": 1.1e-07,
        "output_cost_per_token": 4.4e-07,
        "tpm": 10000000,
        "rpm": 30000,
        "median_latency_ms": 1200,
        "median_ttfb_ms": 350
      }
    }
  ]
}
```

The `tags` field is a space-separated string of classification labels. Use it to filter models by characteristics like quality tier, cost, or input modality. Common tags include `frontier_quality`, `efficient`, `multimodal`, `long_context`, `open_weight`, and `code_specialist`. For example, to find cheap models with large context windows, filter for entries that have both `efficient` and `long_context` in their tags.

The `canonical_snapshot_name` field identifies the same underlying model across different access routes. If gpt-4o is available through both a direct OpenAI key and OpenRouter, both entries share the same `canonical_snapshot_name`. Use this for deduplication.

The `architecture_group_id` field classifies the model's neural architecture (dense transformer, mixture-of-experts, retrieval-augmented, etc.). Use it when building diverse model portfolios or analyzing architectural redundancy across your selected models.


## Error Handling

All errors follow the OpenAI error envelope format:

```json
{
  "error": {
    "message": "Model not found: nonexistent-model",
    "type": "invalid_request_error",
    "param": null,
    "code": null
  }
}
```

The OpenAI SDK raises typed exceptions for these:

```python
from openai import NotFoundError, BadRequestError

try:
    response = client.chat.completions.create(
        model="nonexistent-model",
        messages=[{"role": "user", "content": "Hello"}],
    )
except NotFoundError as e:
    print(f"Model not found: {e.message}")
except BadRequestError as e:
    print(f"Invalid request: {e.message}")
```

When submitting to the queue, a 400 or 404 comes back immediately at enqueue time (before the job is created). Upstream failures during execution are retried by the queue and surface as a 422 on the polling endpoint only after all retries are exhausted.
