# Prompt: Add an endpoint to expose the `model_info_schema` setting

> Hand this to whoever (or whatever) maintains the LiteLLM proxy server.
> It specifies the exact contract EloquentComplete needs.

---

## Task

Add a small admin endpoint to this LiteLLM proxy that returns the value of a
configurable key from `litellm_settings` — specifically the `model_info_schema`
definition.

## Context

This proxy stores a canonical schema for the `model_info` metadata object under
`litellm_settings.model_info_schema` (the key name is deployment-configurable).
The schema is a string containing a TypeScript `interface ModelInfo { ... }`
definition documenting every field returned in the `model_info` object of
`GET /model/info`.

A downstream service (EloquentComplete) needs to fetch this schema **at runtime**
so it can serve it to its own clients without hardcoding a copy. Today there is
no way to read it: `litellm_settings` is not exposed by any existing REST route
(`/settings`, `/get/config/callbacks`, `/config/yaml`, `/registry/export`, etc.
all either 404 or omit it).

## Required contract

**Route:** `GET /model/info/schema`

**Auth:** Same master-key bearer auth as other admin endpoints
(`Authorization: Bearer <LITELLM_MASTER_KEY>`). Reject unauthenticated requests
with the proxy's standard 401.

**Query params:**

- `setting_name` (optional, string) — the key under `litellm_settings` to read.
  Defaults to `"model_info_schema"`. This lets callers stay in sync with a
  deployment that renamed the setting.

**Behavior:**

1. Read the in-memory proxy config (the same loaded `litellm_settings` the proxy
   already holds — do not re-read the YAML from disk if an in-memory copy exists).
2. Look up `litellm_settings[setting_name]`.
3. If present, return it. If absent/unset, return `404` with the proxy's standard
   error envelope and a clear message
   (e.g. `"setting 'model_info_schema' not found in litellm_settings"`).

**Success response (200, `application/json`):**

```json
{
  "setting_name": "model_info_schema",
  "schema": "<the full schema string, e.g. the TypeScript interface definition>"
}
```

- `schema` must be the raw stored value (a string). If the stored value happens
  to be structured (object/array) rather than a string, return it as-is under
  `schema` rather than coercing it.

## Acceptance criteria

- `GET /model/info/schema` with a valid master key returns 200 and the schema
  string currently stored under `litellm_settings.model_info_schema`.
- `GET /model/info/schema?setting_name=some_other_key` returns the value under
  that key, or 404 if it doesn't exist.
- Missing/invalid auth returns 401.
- No request body is required or read (it's a plain GET).
- The endpoint appears in the proxy's OpenAPI spec (`/openapi.json`) so clients
  can discover it.

## Notes

- Keep it read-only; no write/patch counterpart is needed.
- **Only return the single requested key** — do not dump the rest of
  `litellm_settings`. A naive implementation that returns all of `litellm_settings`
  would leak callback configs and possibly credentials.
- Route name is a suggestion. `GET /model/info/schema` sits naturally beside the
  existing `GET /model/info`; if your conventions prefer `/config/model_info_schema`
  or `/get/model_info_schema`, that's fine — just document the final path.
