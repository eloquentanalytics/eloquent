# EloquentComplete — Technical Specification

**Status:** Draft
**Last updated:** 2026-04-16
**Scope:** Product purpose, architecture, behavioral contracts, implementation gaps, and a full testing strategy.

---

## 1. Purpose

EloquentComplete is an OpenAI‑compatible HTTP service that sits in front of LiteLLM. Callers send a standard OpenAI Chat Completions request to EloquentComplete; the service:

1. Parses the request using the OpenAI shape.
2. Detects which optional capabilities the caller is asking for: **search**, **reasoning**, and **tools**.
3. Looks up the target model's profile to determine which capabilities it supports **natively**.
4. Compares requested vs. native: capabilities supported natively are passed through; capabilities not supported natively are **synthesized** (prompt‑based shims) so the target model can still satisfy the request.
5. Forwards the transformed request to LiteLLM.
6. Post‑processes the response to reconstruct synthesized capabilities into their proper OpenAI‑shaped fields (e.g., parsing `<function_call>` blocks into `tool_calls`).
7. Returns an OpenAI‑shaped response to the caller.

The service must work across heterogeneous providers reached through LiteLLM — OpenAI, Anthropic, OpenRouter, HuggingFace, DeepSeek, Gemini, Perplexity, Groq, Mistral, Together, Fireworks — each with slightly different request/response shapes and capability coverage.

## 1a. Design philosophy: deliberately simplified surface

EloquentComplete intentionally exposes a **narrow, opinionated subset** of what OpenAI‑compatible APIs can express. The whole point is to give every backing model the *same* three simple knobs, even if the underlying providers support richer features. Callers get a predictable surface; the service absorbs the heterogeneity.

The three capabilities are modeled as **binary switches with a single, fixed behavior each**:

- **Tools** — the caller hands the service a set of function definitions. The model is allowed to either:
  - emit plain text (no tool call), or
  - pick **one** tool from the list and return its arguments.

  That's it. The simplified surface does not expose:
  - forced tool use (`tool_choice: "required"` or named tool choice) — if present in a request, it is normalized away
  - parallel / multi‑tool calls in a single response — at most one tool call is honored
  - streaming of partial tool arguments (streaming is buffered end‑to‑end; see G5 in §3.3)
  - tool result orchestration beyond one round‑trip per turn

- **Search** — a boolean. When on, the service may perform web searches and supplement the prompt with results before the model responds. When off, no search happens. No `search_context_size`, no tunable depth, no citation policy knobs on the wire.

- **Reasoning** — a boolean: **high‑effort, many‑token reasoning mode** vs. normal mode. When on, the model is instructed (or configured natively) to spend substantially more tokens thinking before answering. There are **no** `low`/`medium`/`high` gradations exposed on the wire; internally any non‑`none` `reasoning_effort` collapses to "on".

These constraints are deliberate and are part of the product contract — they are **not** gaps to be closed.

Consequences for implementation:

- `CapabilityFlags` stays boolean on all three axes.
- `tool_choice` is never forwarded; synthesis never emits a "required" mode.
- Multiple `<function_call>` blocks from a synthetic model collapse to the first valid one.
- `reasoning_effort` level is not forwarded verbatim; native‑reasoning models receive a provider‑appropriate equivalent of "high" when the switch is on and no reasoning config otherwise.
- `web_search_options.search_context_size` is accepted on input but not surfaced — the service either does search or it doesn't.

Consequences for testing:

- No per‑level reasoning tests; just on/off.
- No parallel‑tool‑call tests.
- No forced‑tool‑choice tests except to assert that the service strips/normalizes them.

## 2. Terminology

| Term | Definition |
|---|---|
| **Capability** | One of `search`, `reasoning`, `tools`. The three axes of optional behavior the service handles. |
| **Requested** | Capabilities the caller's request implies (detected from fields like `reasoning_effort`, `tools`, `web_search_options`). |
| **Native** | Capabilities the target model supports directly, declared in its `ModelProfile.native`. |
| **Required constraint** | A hard rule on a `ModelProfile`: `required.cap = true` means the cap **must** be present in any request; `required.cap = false` means it **must not** be present; absent means optional. |
| **Synthetic** | A capability the caller wants that the model does not support natively, and which the service reproduces via prompt engineering and response parsing. |
| **Needed (synthetic)** | `requested AND NOT native` — the set of capabilities that must be synthesized. |
| **Profile** | A `ModelProfile` — `{model_id, provider_id, native, required?}`. |

## 3. Current state (as of this spec)

### 3.1 Source tree

```
src/
  types.ts                 # Request/response/profile/capability types
  capabilities.ts          # detect / resolve / compatibility / isCompatible
  transform/
    request.ts             # Strip synthetic fields, inject system prompts
    response.ts            # Extract <function_call> blocks → tool_calls

tests/
  fixtures/
    model-profiles.ts      # 10 synthetic profiles covering constraint combinations
    real-models.ts         # 7 real profiles (OpenAI, OpenRouter, HuggingFace)
    requests/              # 8 fixture files keyed by 3-bit cap combo (000…111)
  helpers/
    validators.ts          # Structural assertions on requests and responses
    integration.ts         # sendRequest() → fetch LiteLLM
  unit/                    # One test file per cap combo, matrix over synthetic profiles
  integration/             # One test file per cap combo, matrix over real models
```

### 3.2 What is implemented

- Capability **detection** for all three axes from the standard OpenAI fields.
- Capability **compatibility** checking (required / forbidden / optional) per profile.
- Request‑side **synthesis** for all three capabilities (system‑prompt injection plus field stripping).
- **Synthetic search pipeline** (`src/search/`): pre‑post Brave Web Search with pluggable `SearchBackend`, 400‑char query derivation, 5 s `AbortController` timeout, 5 min in‑memory TTL‑LRU, XML‑tagged two‑part injection (system `<search_usage>` + user‑message `<search_results>` prelude), graceful empty‑note fallback on every error class. Search runs at the job‑post boundary (`src/handler.ts`) so the bound worker claims an already‑grounded request; there is no response‑side search transform in the job board (§5.5). Design notes in `dev/SEARCH.md`.
- Response‑side **synthesis reconstruction** for `tools` only (regex extraction of `<function_call>` blocks).
- Unit tests across a 2³ matrix × request variants × synthetic profiles.
- Contract tests over every search fixture × real‑model profile with a scripted `SearchBackend`.
- Live integration tests over seven real provider models, plus a Brave‑gated search integration and a Brave+LiteLLM end‑to‑end smoke.

### 3.3 What is not yet implemented

| # | Gap | Impact |
|---|---|---|
| G1 | **No HTTP server / ingress endpoint.** | Callers cannot call the service. The primary purpose is not yet deliverable. |
| G2 | **No orchestrator.** The pipeline exists only as inlined glue inside each integration test. | Any ingress layer would re‑implement the wiring. |
| G3 | **No model registry.** Nothing maps `request.model` → `ModelProfile`. | Runtime has no way to know what to synthesize. |
| G4 | `provider_id` is declared on `ModelProfile` but never consulted. | No place to encode per‑provider quirks. |
| ~~G5~~ | ~~**Streaming unsupported.**~~ **Not planned.** Synthetic reasoning and synthetic tools both require a buffered full response to extract boundary-delimited blocks (`<thinking>`, `<function_call>`). The service accepts `stream: true` and returns the buffered response in a single SSE frame; a true chunked implementation is out of scope for the simplified surface. | — |
| ~~G6~~ | ~~**Synthetic search is one‑sided.**~~ **Resolved.** Synthetic search runs pre‑post at the job‑post boundary (§5.4/§5.5): one Brave call → XML‑tagged injection → the grounded request is stored and claimed by the bound worker (one search, one model call). Design notes in `dev/SEARCH.md`. | — |
| ~~G7~~ | ~~**Synthetic reasoning has no response‑side processing.**~~ **Resolved.** `transformResponse` now extracts `<thinking>...</thinking>` blocks into `message.reasoning_content` and strips them from user‑visible content. Trigger and extraction design in `dev/REASONING.md`. | — |
| ~~G8~~ | ~~**Single‑tool‑call contract not enforced on the response side.**~~ **Resolved.** `transformResponse` collapses parallel `tool_calls` to the first entry on both synthetic and native paths. | — |
| ~~G9~~ | ~~**Multi‑turn tool follow‑up not handled.**~~ **Resolved.** `src/transform/conversation.ts` rewrites `assistant.tool_calls` into `<function_call>` blocks and `role: "tool"` messages into `<function_result>` envelopes on a `role: "user"` turn. Synthetic tool‑call IDs are content‑addressed (`call_synthetic_<12‑hex sha256 of name+canonical arguments>`) so identical `(name, arguments)` pairs produce identical IDs across turns. | — |
| G10 | **Search shape not canonicalized** for native‑search providers. Both `tools:[{type:"web_search"}]` and `web_search_options` detect identically, but providers accept different shapes. | Native search may reach the provider in an unaccepted form. |
| ~~G11~~ | ~~**`tool_choice` normalization missing.**~~ **Resolved.** `transformRequest` strips `tool_choice` unconditionally before dispatch on both synthetic and native paths. | — |
| ~~G12~~ | ~~**No error mapping.**~~ **Resolved.** `src/upstream/errors.ts` maps non‑2xx upstream responses to the canonical OpenAI error envelope via `mapUpstreamError` + `UpstreamError`. | — |
| ~~G13~~ | ~~**Message content normalization incomplete.**~~ **Resolved.** `appendToLastUserMessage` preserves array‑form `content` when injecting the reasoning trigger; assistant messages mixing text and `tool_calls` survive both transform paths unchanged. | — |
| G14 | **No provider‑specific adapters.** E.g., Anthropic tool use arrives as content blocks, DeepSeek returns reasoning in `reasoning_content`, OpenAI o‑series forbids `temperature`. | Transformed requests will fail or return shapes the service does not know how to read. |
| ~~G15~~ | ~~**`transformResponse` is untested at the unit level.**~~ **Resolved.** Full response‑side unit suite lives at `tests/unit/response/{000…111}.test.ts` plus snapshot/property coverage. | — |

## 4. Target architecture

```
                        ┌────────────────────────┐
    caller (OpenAI   ──►│  HTTP ingress          │
    client)             │  POST /v1/chat/...     │
                        └──────────┬─────────────┘
                                   │
                        ┌──────────▼─────────────┐
                        │  Orchestrator           │
                        │  handleChatCompletion() │
                        └──────────┬─────────────┘
                                   │
                     ┌─────────────┼────────────────────────┐
                     ▼             ▼                        ▼
            ┌──────────────┐  ┌────────────┐      ┌──────────────────┐
            │ Registry     │  │ Capability │      │ Provider adapter │
            │ model_id →   │  │ pipeline   │      │ (per provider_id)│
            │ ModelProfile │  │ detect/    │      │                  │
            └──────────────┘  │ validate/  │      └────────┬─────────┘
                              │ resolve    │               │
                              └─────┬──────┘               │
                                    ▼                      │
                       ┌──────────────────────┐            │
                       │ Request transformer  │◄───────────┘
                       │ (native/synthetic)   │
                       └──────────┬───────────┘
                                  ▼
                       ┌──────────────────────┐
                       │ LiteLLM client       │
                       │ (buffered)           │
                       └──────────┬───────────┘
                                  ▼
                       ┌──────────────────────┐
                       │ Response transformer │
                       │ - tool reconstruction│
                       │ - search loop        │
                       │ - reasoning exposure │
                       │ - provider normalize │
                       └──────────┬───────────┘
                                  ▼
                           OpenAI-shaped
                            response (buffered)
```

### 4.1 New source modules to add

| Module | Responsibility |
|---|---|
| `src/server.ts` | Node HTTP server; routes `POST /v1/chat/completions`. |
| `src/handler.ts` | `handleChatCompletion(request, deps) → response` — the orchestrator. |
| `src/registry.ts` | `resolveProfile(modelId): ModelProfile`; pluggable backing store. |
| `src/providers/*.ts` | One adapter per provider: `normalizeRequest`, `normalizeResponse`, capability quirks. |
| ~~`src/stream.ts`~~ | **Not planned.** Streaming is buffered‑only (see G5). |
| ~~`src/search/executor.ts`~~ | **Landed.** Pluggable‑backend web‑search executor for synthetic search (Brave by default), wired into the sync facade at the job‑post boundary (`src/handler.ts`, before `postJob`). See `dev/SEARCH.md`. |
| ~~`src/errors.ts`~~ | **Landed** at `src/upstream/errors.ts`. Maps upstream HTTP failures into the OpenAI error envelope. |
| ~~`src/transform/conversation.ts`~~ | **Landed.** Multi‑turn synthetic‑tool rewriter: flattens `assistant.tool_calls` into `<function_call>` blocks and `role: "tool"` messages into `<function_result>` envelopes (G9). |

### 4.2 Existing modules to extend

| Module | Extension |
|---|---|
| `src/capabilities.ts` | Expose `reasoning_effort` level (not just boolean) in detection and resolution. |
| `src/transform/request.ts` | ~~Multi‑turn synthetic‑tool rewriting~~ (landed in `src/transform/conversation.ts`, G9); preserve non‑text message parts (G13 landed); per‑level reasoning hints; idempotent on repeated application. |
| `src/transform/response.ts` | ~~Add `synthetic.search` branch~~ **Done** — strips stray `<search_query>` echoes; search itself runs pre‑model. ~~`synthetic.reasoning` branch (extract `<thinking>`)~~ **Done** (G7). ~~Stable tool‑call IDs derived from content hash~~ **Done** (G9). Multi‑choice safety still outstanding. |
| `src/types.ts` | Add error types, reasoning‑effort‑aware flags, conversation/turn model. (Streaming types omitted — G5 not planned.) |

## 5. Capability pipeline — behavioral contract

### 5.1 Detection (`detectCapabilities`)

All three outputs are booleans — the simplified surface (§1a) does not track sub‑levels.

- `search` is true iff the request has `web_search_options` **or** any `tools[i].type === "web_search"`. Any `search_context_size` is ignored.
- `reasoning` is true iff `reasoning_effort` is present **and not** `"none"`. The specific level (`low`/`medium`/`high`) is discarded at detection time.
- `tools` is true iff any `tools[i].type === "function"`. `tool_choice` is ignored at detection time and stripped downstream.

### 5.2 Compatibility (`isCompatible` / `validateCompatibility`)

For each capability:

| `profile.required[cap]` | `requested[cap]` | Result |
|---|---|---|
| `undefined` | any | compatible |
| `true` | `true` | compatible |
| `true` | `false` | **incompatible** (`"cap is required but not in request"`) |
| `false` | `false` | compatible |
| `false` | `true` | **incompatible** (`"cap must not be in request"`) |

Failure throws `IncompatibleRequestError` with a semicolon‑joined error string.

### 5.3 Needed synthesis (`resolveNeeded`)

`needed[cap] = requested[cap] && !native[cap]` for each of the three caps.

### 5.4 Request transformation

> **Execution boundary (job board).** In the current `lib/jobs` job‑board
> architecture there is no in‑process LiteLLM dispatch: a request becomes a
> `jobs` row that a bound worker later claims and runs. "Before the model is
> called" therefore means **before the job row is stored** — synthetic search
> runs at the sync‑facade / job‑post boundary (`src/handler.ts`,
> `handleChatCompletion`, before `postJob`), and the (possibly transformed)
> request is what gets hashed, inserted, and claimed. Only the synthetic‑search
> leg of this section is implemented in `lib/jobs`; the reasoning / tools /
> native‑dispatch / provider‑normalization legs below describe the
> pre‑restructure `complete` proxy and are not part of the job‑board source.

- If nothing is synthetic, the request is still normalized (`tool_choice` removed, `reasoning_effort` collapsed to on/off) but otherwise passed through.
- **Synthetic search** removes `web_search_options` and all `web_search`‑typed tools, then folds search results into the messages **before the job row is stored** (§5.5): the service derives a query from the last user message, runs one Brave call, injects a `<search_usage>` system message plus a `<search_results>` prelude on the last user turn, and stores that grounded, search‑free request. The bound worker then claims a single request that already carries the grounding — one search, one model call, no `<search_query>` loop. Activation is `requested.search && !native.search`; the job board has no model profiles, so `native.search` is always false at the wiring site (the worker is opaque), and activation reduces to "the caller asked for search and a `BRAVE_API_KEY` backend is configured." With no backend configured, `web_search_options` passes through to the worker verbatim. Implemented in `src/search/` (`applySyntheticSearch`); design notes in `dev/SEARCH.md`.
- **Synthetic reasoning** removes `reasoning_effort` from the outbound request; sets a large `max_tokens` budget (default 16384); appends a chain‑of‑thought suffix to the last user message. Because the surface is binary, there is only one synthesis recipe — no per‑level variants.
- **Synthetic tools** removes function‑typed tools and any `tool_choice`; injects a system‑prompt clause describing the tool schemas and the `<function_call>` convention. The clause explicitly tells the model to call **at most one** tool or to answer in plain text.
- Native dispatch also enforces the simplified surface: `tool_choice` is always stripped; `reasoning_effort` for native reasoning models is collapsed to the provider's "high" equivalent when the switch is on and omitted when off; `search_context_size` is dropped.
- All injections are appended to an existing system message (preserving prior content) or prepended as a new system message if none exists.

### 5.5 Response transformation

- **No synthetic** → pass‑through after provider normalization.
- **Synthetic tools** → regex‑extract `<function_call>{...}</function_call>` blocks; take the **first valid block only**; populate `choice.message.tool_calls` with that single call; remove all extracted blocks from `content`; set `finish_reason` to `"tool_calls"`. If no valid block parses, the response is returned as plain text unchanged. This enforces the "one tool or raw text" contract from §1a.
- **Synthetic search** → executed pre‑post as described in §5.4: search runs at the job‑post boundary and the grounded request is what the worker claims. The service does *not* loop — one search, one model call. There is **no response‑side search transform** in the job board: the worker's delivered result is returned by the sync facade verbatim (the pre‑restructure `complete` proxy stripped stray `<search_query>` echoes in `transformResponse`; that module does not exist in `lib/jobs`, and because the default flow never instructs the model to emit a `<search_query>` tag there is nothing to strip). Implemented in `src/search/` with Brave as the default backend; see `dev/SEARCH.md`.
- **Synthetic reasoning** (to implement) → extract `<thinking>` or equivalent blocks; expose them in a dedicated response field (`reasoning_content` to align with DeepSeek, or `reasoning` as LiteLLM surfaces it for o‑series); strip from `content`. Same canonical field whether reasoning was native or synthetic.
- **Provider normalization** (to implement) → per `provider_id`, fold provider‑specific shapes into the canonical OpenAI shape: Anthropic `content: [{type: "tool_use"}]` → `tool_calls`; DeepSeek `reasoning_content` → canonical reasoning field; multiple native `tool_calls` → first only, to honor the simplified contract.

## 6. Model profiles

### 6.1 Shape

```ts
interface ModelProfile {
  model_id: string;
  provider_id: string;
  native: { search?: boolean; reasoning?: boolean; tools?: boolean };
  required?: { search?: boolean; reasoning?: boolean; tools?: boolean };
}
```

### 6.2 Required real‑model coverage

The integration test matrix must eventually include at least one real profile per quirk cluster below.

| Provider | Example model_id | Native | Quirks |
|---|---|---|---|
| OpenAI | `gpt-4.1-nano` | tools | — |
| OpenAI | `gpt-4o-mini` | tools, search (preview) | `web_search_options` accepted |
| OpenAI | `o4-mini` | reasoning, tools | `required.reasoning = true`; forbids `temperature`; exposes `usage.reasoning_tokens` |
| Anthropic | `claude-sonnet-4-6` | tools, reasoning (extended thinking) | Rejects `tool_choice: "required"` on some model families; different `max_tokens` semantics; tool use as content blocks |
| DeepSeek | `deepseek-reasoner` | reasoning | Response has `reasoning_content` separate from `content` |
| Gemini | `gemini-2.0-flash` | tools, search (grounding) | Distinct tool JSON; search grounding metadata |
| Perplexity | `sonar-pro` | search | No function calling; citations surfaced |
| Groq | `llama-3.3-70b-versatile` | tools | Very fast but strict JSON schema validation |
| Mistral | `mistral-large` | tools | — |
| OpenRouter | `openrouter/openai/gpt-4.1-nano` | tools | OpenRouter translation layer |
| OpenRouter | `openrouter/anthropic/claude-sonnet-4-6` | tools, reasoning | OpenRouter → Anthropic translation |
| OpenRouter | `openrouter/deepseek/deepseek-reasoner` | reasoning | OpenRouter → DeepSeek translation |
| HuggingFace | `huggingface/meta-llama/Llama-3.1-8B-Instruct` | (none) | Full synthetic path |

## 7. Testing strategy

### 7.1 Test pyramid target

```
                    ┌─────────────────────┐
                    │ Live integration    │  narrow, real providers
                    │ ~dozens of tests    │
                    ├─────────────────────┤
                    │ Mocked HTTP /       │  recorded provider replies
                    │ contract tests      │  no network
                    ├─────────────────────┤
                    │ Snapshot / property │  combinatorial regression net
                    ├─────────────────────┤
                    │ Unit — request      │  ✅ already exists
                    │ Unit — response     │  ⚠ missing, must add
                    │ Unit — orchestrator │  ⚠ blocked on orchestrator
                    └─────────────────────┘
```

### 7.2 Layer‑by‑layer plan

#### 7.2.1 Unit tests (no network, no mocks)

Existing: `tests/unit/{000…111}.test.ts` exercise `detectCapabilities`, `isCompatible`, `resolveNeeded`, `transformRequest`.

**Add:**

- `tests/unit/response/{000…111}.test.ts` — mirror of the request unit tests, driven by `tests/fixtures/responses/` (new). For each cap combo:
  - Synthetic tool reconstruction from `<function_call>` blocks
  - Synthetic reasoning extraction of `<thinking>` blocks
  - Synthetic search extraction of `<search_query>` blocks (contract only at this layer)
  - Pass‑through when nothing is synthetic
- `tests/unit/extraction.test.ts` — regex/parser edge cases, **subject to the single‑tool contract**:
  - Malformed JSON in `<function_call>` → no tool call, content returned unchanged
  - Nested braces inside arguments → first valid block parsed
  - Multiple valid blocks in one response → **only the first is returned**; remaining blocks stripped from content
  - Block mid‑prose, block surrounded by code fences
  - Missing `arguments` → treated as `{}`
  - Block with only malformed content → fallback to plain text
- `tests/unit/simplified-surface.test.ts` — contract enforcement:
  - `tool_choice: "required"` is stripped on both native and synthetic dispatch paths
  - `tool_choice: { type: "function", function: { name } }` is stripped
  - `search_context_size` is not forwarded
  - `reasoning_effort: "low" | "medium" | "high"` all produce the same on‑wire request for a given profile; `reasoning_effort: "none"` is equivalent to absent
  - Native response with multiple `tool_calls` is trimmed to the first
- `tests/unit/multiturn.test.ts` — conversation rewriting:
  - Synthetic tool follow‑up: `role: "tool"` message is rewritten into a user/system convention the model can read
  - Stable IDs across turns (content‑hash derived)
- `tests/unit/message-shapes.test.ts`:
  - Array‑form `content` with mixed text parts
  - System message absent vs. present vs. multiple system messages
  - Assistant message with both `content` and `tool_calls`
- `tests/unit/registry.test.ts` — once the registry exists: lookup hits, misses, aliases.
- `tests/unit/orchestrator.test.ts` — once `handleChatCompletion` exists: verify it composes the pipeline end‑to‑end against a stub transport.

#### 7.2.2 Contract tests (no network, asserting outgoing payload shape)

Create `tests/contract/` with a transport mock that captures what the service **would have sent** to LiteLLM. For every `(request fixture × profile)` pair the matrix must assert:

- The model string is rewritten to `profile.model_id`.
- Native cap fields are forwarded unmodified.
- Synthetic cap fields are fully removed from the outgoing request.
- Unknown/passthrough keys (e.g., `temperature`, custom `metadata`) are forwarded untouched.
- Provider quirks are applied when the profile's `provider_id` dictates.

#### 7.2.3 Mocked HTTP tests

Use `undici` `MockAgent` or MSW. `tests/mocked/` contains recorded/canned responses:

- OpenAI‑shape with a single `tool_calls` entry → pass‑through
- OpenAI‑shape with multiple parallel `tool_calls` → collapsed to the first (simplified surface)
- DeepSeek‑shape with `reasoning_content` → normalized to canonical field
- Anthropic‑shape with `content: [{type: "tool_use"}]` as LiteLLM surfaces it → normalized to single `tool_calls`
- Synthetic text containing one `<function_call>` → reconstructed
- Synthetic text with two `<function_call>` blocks → only the first is returned
- Malformed synthetic text → graceful fallback to content
- Upstream 400 / 429 / 500 → OpenAI‑shaped error JSON

#### 7.2.4 Snapshot tests

`tests/snapshot/transforms.test.ts`:

- For every `(fixture, profile)` pair where `isCompatible`, snapshot:
  1. The transformed outgoing request
  2. The reconstructed inbound response given a canned upstream body
- Generated once via `vitest --update-snapshots`; subsequent runs are a regression guard.

Approximate size: 8 combos × 3–5 variants × 10 profiles × 2 snapshots ≈ 500–800 entries.

#### 7.2.5 Property tests (`fast-check`)

`tests/property/*.test.ts`:

- **Round‑trip invariance**: `detectCapabilities(transformRequest(r, native, requested))` equals `requested AND native` (plus the model‑required constraint holds).
- **Idempotency**: Applying `transformRequest` a second time produces the same result.
- **Tool round‑trip**: Given a random tool schema and a model that echoes a matching `<function_call>`, the response transformer reproduces the original name and arguments exactly.
- **At‑most‑one tool**: For any response, the number of `tool_calls` in the transformed output is 0 or 1 — never more.
- **Extraction determinism**: `extractFunctionCalls` on any string returns a stable list and never throws.

#### 7.2.6 Streaming tests

**Not planned.** Streaming is explicitly out of scope (see G5 in §3.3); the service is buffered end‑to‑end. No streaming test layer will be added.

#### 7.2.7 Live integration tests

`tests/integration/{000…111}.integration.test.ts` exist and POST to LiteLLM.
`tests/fixtures/real-models.ts` covers the clusters in §6.2 (OpenAI, OpenRouter,
HuggingFace, Anthropic, DeepSeek, Perplexity, Gemini).

`tests/integration/native-assertions.integration.test.ts` asserts provider‑
specific response surface (all five live):

- On o‑series, `usage.completion_tokens_details.reasoning_tokens` is present.
- On Perplexity, search `citations` array is present with string URLs.
- On Gemini, top‑level `vertex_ai_grounding_metadata` array is present
  (LiteLLM surfaces Gemini grounding at the response top level, not per‑choice).
- On DeepSeek, `reasoning_content` is surfaced on the canonical message field.
- On Anthropic, `tool_use` content blocks are normalized to OpenAI `tool_calls`
  (LiteLLM handles the translation; G14 provider adapters not required).

### 7.3 Fixture organization

```
tests/fixtures/
  model-profiles.ts          # synthetic profiles (existing)
  real-models.ts             # real profiles (expand)
  requests/                  # caller-shaped requests (existing), keyed 000…111
  responses/                 # upstream-shaped replies (NEW), keyed by scenario
    synthetic/               # what a non-capable model might emit
      tool-single.ts
      tool-multiple.ts
      tool-malformed.ts
      reasoning-thinking.ts
      search-query.ts
    native/                  # what real providers emit
      openai-tool-calls.ts
      openai-o-series-reasoning.ts
      deepseek-reasoning-content.ts
      anthropic-tool-use.ts
      gemini-grounding.ts
      perplexity-citations.ts
  conversations/             # multi-turn scenarios (NEW), keyed 000…111
    tool-single-roundtrip.ts
    tool-chain-two-calls.ts
```

### 7.4 Assertion helpers to add

Extend `tests/helpers/validators.ts`:

- `assertSyntheticResponseReconstructed(response, synthetic)` — complement to `assertSyntheticCapsRemoved`.
- `assertNoCoTLeak(response)` — no `<thinking>` or equivalent tokens in user‑visible content.
- `assertStableToolCallIds(response, prior)` — IDs are consistent across turns.
- `assertOpenAIErrorShape(body)` — `error.type`, `error.message`, `error.code`.

### 7.5 Coverage matrix (conceptual)

The full combinatorial space is:

```
variants × profiles × scenarios
```

Where:
- **variants** = every surface variant in `tests/fixtures/requests/*` (the way a cap is expressed, e.g. `tools` array vs `web_search_options`)
- **profiles** = every profile in either `model-profiles.ts` (synthetic test matrix) or `real-models.ts` (live)
- **scenarios** = `{request, response, multiturn, error}` (streaming omitted — G5 not planned)

Unit + contract + snapshot cover the full matrix cheaply. Mocked HTTP covers the scenarios that depend on upstream shape. Live integration cherry‑picks a representative slice per provider.

## 8. Priority roadmap

1. **Deliver the ingress path.** Implement `src/server.ts`, `src/handler.ts`, `src/registry.ts` so the service can actually be called. Without this, nothing else delivers the primary purpose.
2. ~~**Finish response‑side synthesis.**~~ **Done.** Synthetic search injects pre‑model (§5.4/§5.5); synthetic reasoning extracts `<thinking>` blocks into `reasoning_content` (G7); synthetic tool calls carry content‑addressed IDs (G9).
3. **Add mocked HTTP / contract layer.** Unlocks fast, deterministic, credential‑free provider‑quirk testing.
4. **Broaden real models.** Add Anthropic and DeepSeek first (two distinct response‑shape divergences), then Gemini and Perplexity.
5. ~~**Unit test `transformResponse`.**~~ **Done** — full response‑side unit suite at `tests/unit/response/{000…111}.test.ts` (G15).
6. ~~**Multi‑turn tool fixtures + stable tool‑call IDs.**~~ **Done** — `src/transform/conversation.ts` rewrites multi‑turn tool exchanges; content‑hash IDs guarantee stability across turns (G9).
7. **Provider adapter layer.** Codify per‑`provider_id` quirks.
8. ~~**Streaming.** Once buffered behavior is solid.~~ **Not planned** (see G5 in §3.3).
9. **Error mapping + property tests + snapshot grid.** Hardening (error mapping landed as G12; property + snapshot grids landed with §7).

## 9. Open questions

- ~~Search backend: Brave, Tavily, Perplexity API, SerpAPI, or pluggable?~~ **Resolved.** Pluggable via the `SearchBackend` interface in `src/search/types.ts`; Brave is the default (independent index, OpenAPI‑style JSON, single‑key auth). See `dev/SEARCH.md`.
- ~~Search budget: how many results / how many tokens of result context to inject per query.~~ **Resolved.** Top 5 Brave results, snippet‑only (~1 kB per injection). Not exposed as a caller knob per §1a. Number of rounds fixed at one.
- Reasoning exposure field: align with OpenAI's `reasoning` or DeepSeek's `reasoning_content`? (Recommendation: canonicalize internally, emit both on the wire if cheap.)
- Reasoning token budget: is 16384 the right default synthetic cap? Should native‑reasoning models receive a provider‑specific mapping of the "on" switch (e.g., Anthropic extended thinking `budget_tokens`, OpenAI o‑series `reasoning_effort: "high"`)?
- ~~Streaming synthetic tools: do we buffer the entire response and then stream, or emit incrementally once the closing tag lands? (Easier under the single‑tool contract — there is only one tag to wait for.)~~ **Resolved.** Streaming is not planned (see G5 in §3.3); the service is buffered end‑to‑end.
- Registry source of truth: static file, environment, YAML, or a live LiteLLM `/model/info` query?
- Authentication: passthrough of the caller's `Authorization` header vs. per‑caller keys in front of a shared LiteLLM master key.
