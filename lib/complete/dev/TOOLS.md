# Synthetic Tools

## What it is

Callers speak OpenAI. Some models they talk to don't have native
function-calling support. When the caller hands the service a `tools`
array against such a model, EloquentComplete describes the available
functions in the system prompt, asks the model to emit a
`<function_call>{...}</function_call>` block when it wants to call
one, and parses that block back into the canonical OpenAI `tool_calls`
shape on the response side. That round trip is "synthetic tools" and
it lives in `src/transform/request.ts` and `src/transform/response.ts`.

The contract is binary (per §1a of `TECHNICAL_SPECIFICATION.md`).
Either tools are on (the caller passed function definitions) or they
aren't. There is no `tool_choice: "required"`, no named choice, no
parallel calls, no per‑tool override surfaced to the caller. The model
either answers in plain text **or** calls **one** tool — never both,
never two.

## Activation

```
requested.tools ← request.tools?.some(t => t.type === "function")
native.tools    ← profile.native.tools
synthetic       ← requested.tools && !native.tools
```

`transformRequest` runs the synthetic-tools branch only when
`synthetic` is true. Native dispatch still strips `tool_choice` and
honours the at‑most‑one contract, but the function definitions
themselves pass through as the provider expects them.

## Pipeline

```
caller request
   │
   ▼
detectCapabilities + resolveFlags        src/capabilities.ts
   │
   ▼
applySyntheticSearch                     src/search/executor.ts
   (no-op for tools)
   │
   ▼
transformRequest                         src/transform/request.ts
   ├── filter tools[] → drop "function" entries
   ├── delete tool_choice
   ├── build JSON schemas array
   └── inject system clause:
        "You have access to the following functions.
         To call a function, respond with a
         <function_call>{...}</function_call> block.
         Available functions: <schemas>"
   │
   ▼
LiteLLM dispatch
   │
   ▼
transformResponse                        src/transform/response.ts
   ├── regex-extract <function_call>{json}</function_call>
   ├── JSON.parse each body; skip malformed
   ├── populate choice.message.tool_calls
   ├── strip the block(s) from content
   └── set finish_reason = "tool_calls"
```

Two passes, request-side and response-side, sandwiching a single
upstream call. No loop, no agent runtime, no second model invocation.

## The injected format

### Request side — system clause

Appended to the existing system message (or prepended as a new system
message if none exists):

```
You have access to the following functions. To call a function, respond with a <function_call>{"name": "function_name", "arguments": {...}}</function_call> block.

Available functions:
[
  {
    "name": "get_weather",
    "description": "Get the current weather for a location",
    "parameters": {
      "type": "object",
      "properties": {
        "location": { "type": "string", "description": "City name" }
      },
      "required": ["location"]
    }
  },
  ...
]
```

The schemas are the caller's `function.parameters` — JSON Schema
already, since that is the OpenAI contract. We re-emit them verbatim
so the model sees the same parameter constraints the caller declared.

### Response side — extraction

Regex: `/<function_call>\s*(\{[\s\S]*?\})\s*<\/function_call>/g`.

For every match the service `JSON.parse`s the body and shapes it into
the canonical OpenAI tool-call object:

```jsonc
{
  "id": "call_synthetic_0",
  "type": "function",
  "function": {
    "name": "get_weather",
    "arguments": "{\"location\":\"London\"}"
  }
}
```

Parses that throw are silently skipped — the service does not surface a
parse error to the caller. If no block parses cleanly, the response is
returned as plain text and `finish_reason` is left as the model
provided it. If at least one parses, the surviving call (per the
single-tool contract) is attached, every `<function_call>` block is
stripped from `content`, and `finish_reason` is set to `"tool_calls"`.

## Decision log

### XML delimiters around a JSON body

The block uses XML-style open/close tags (`<function_call>...
</function_call>`) wrapping a JSON payload. This mirrors the
[Hermes function-calling format](https://github.com/NousResearch/Hermes-Function-Calling)
that Nous Research developed for Llama-class models — `<tool_call>
{json}</tool_call>` — and it matches Anthropic's
[XML-tag prompt-engineering guidance](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/use-xml-tags).
Why this hybrid:

- **JSON for the payload** because the parameter schemas are already
  JSON Schema and the callers' downstream code already speaks JSON.
  Re-emitting another DSL would be a needless impedance mismatch.
  Industry surveys ([Function Calling Guide](https://www.promptingguide.ai/applications/function_calling),
  [LLM JSON resources](https://github.com/imaurer/awesome-llm-json))
  treat JSON as the default.
- **XML tags for the boundary** because regex-extracting a balanced
  JSON object from prose is hard, and balanced-paren or bracket
  parsing is brittle. A literal `<function_call>` opening token
  followed by `</function_call>` gives the response transformer a
  trivial, deterministic split point.
- **Lazy quantifier** (`\{[\s\S]*?\}`) so that nested braces in a
  single arguments object don't extend the match into the next block.

### System-prompt placement of the tool catalogue

Tool definitions are *instructions* to the model — "here are the
functions you may invoke and how to invoke them." Per the same
attention argument that drove search prelude placement
([Lost in the Middle](https://arxiv.org/abs/2307.03172) plus the
universal practice of role boundaries), instructions live in the
system message. The catalogue does not need to be adjacent to the
question; it needs to be authoritatively scoped to the conversation.

The caller's existing system content is preserved — we **append** the
clause, never replace, so a system prompt of "Be concise." doesn't get
silently dropped.

### One tool, or plain text — never both

Per §1a the simplified surface promises at most one tool call per
response. The instruction in the clause is "respond with a
`<function_call>` block" (singular). The response transformer is the
enforcement point: even if the model emits multiple blocks, only the
first valid one should populate `tool_calls`; the rest should be
stripped from content silently. Spec §5.5 is explicit on this.

This is a deliberate amputation of OpenAI's
[parallel function calling](https://developers.openai.com/api/docs/guides/function-calling)
feature. Parallel calls are useful for agents that orchestrate many
side-effecting operations per turn, but they multiply the surface
area: the caller must thread tool-call IDs back to results, the service
must order them, providers disagree about whether IDs persist across
streaming chunks. The simplified surface is "one tool or no tool",
which lets a caller treat any tool-call response as a function plus
its arguments without bookkeeping.

> **Note:** the current `transformResponse` implementation returns
> *all* parsed blocks, not just the first. Tracked as Spec G8.

### `tool_choice` is always stripped

`tool_choice: "required"` and named-tool choice are both outside the
simplified surface. They are stripped on the synthetic dispatch path
and should be stripped on the native path too (Spec G11). Reasons:

1. **Provider disagreement.** OpenAI's `tool_choice: "required"`
   semantics differ from Anthropic's
   [`tool_choice`](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview),
   which differ again from Llama's `auto`/`none`/`any` taxonomy. There
   is no portable mapping.
2. **Forced-choice has no synthetic equivalent that respects the
   one-tool contract.** If we tried to honour `tool_choice: "required"`
   in a synthetic catalogue, we would have to instruct the model "you
   MUST emit a `<function_call>` block" — but the model can still
   refuse, and the service has no recourse.
3. **The "must call X but allow others" gap** that even OpenAI itself
   ([acknowledged here](https://community.openai.com/t/feature-request-guarantee-a-specific-tool-call-without-blocking-parallel-calls/1375231))
   has no clean answer. Punting on the whole feature is cheaper than
   half-implementing it.

Callers that need forced choice should call the provider directly.

### JSON-Schema parameters passed through verbatim

The system clause re-serialises `function.parameters` as
`JSON.stringify(schemas, null, 2)` with no transformation. The model
sees exactly what the caller declared:

- **Type information** (`"type": "string"`, `"type": "object"`),
- **Property descriptions** (`"description": "City name"`),
- **Required fields** (`"required": ["location"]`).

Anthropic's
[tool-use guidance](https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use)
recommends "extremely detailed descriptions… aim for at least 3-4
sentences per tool description." We do not pad descriptions for the
caller — if their schema is sparse, the model gets sparse instructions
— but we do not strip what they provide either.

Pretty-printing (`null, 2`) is deliberate: it costs a few tokens but
materially improves the model's ability to read nested schemas, which
is the whole point of including them.

### Single round-trip per turn

The service invokes the model exactly once per caller request. The
response either contains a tool call (which the caller is responsible
for executing and then sending back as a follow-up message) or plain
text. The service does **not**:

- Execute the tool itself (it cannot — the tool is in the caller's
  application).
- Re-invoke the model with the tool result (one request in → one
  response out).
- Implement [ReAct-style](https://arxiv.org/abs/2210.03629) reasoning
  loops, planner/executor splits, or any other agent runtime.

The service is a transformer between OpenAI shape and provider shape.
Agent loops live above it.

### Skip malformed JSON silently, don't error the request

If `JSON.parse` throws on a `<function_call>` body, the service drops
that match and continues. Reasons mirror the search-error policy:

- The caller's chat completion never fails because the model emitted
  garbage in a tag.
- A malformed call can't be executed anyway; surfacing it as an error
  buys the caller nothing.
- The next match in the same response might still be valid (rare but
  possible).

If *every* match fails to parse, the response is returned as plain
text — the caller gets the model's prose unchanged. This is the
graceful fallback documented as the "raw text" branch of §1a.

[Schema-aligned parsing libraries](https://boundaryml.com/blog/schema-aligned-parsing)
exist (BAML, Instructor, Outlines) that retry-on-failure with
constrained generation. We do not use them today because they require
either model retraining or token-level constrained sampling, both of
which exceed what a transparent service can do without owning inference.

### Synthetic tool-call IDs

Generated IDs follow `call_synthetic_${idx}` where `idx` is the
0-based position of the call in the response. This is deliberately
*not* derived from a content hash and is *not* stable across turns —
issues tracked under Spec G9. A future revision will use a content
hash so that a follow-up `role: "tool"` message arriving with the same
ID maps back to the original call deterministically.

### No streaming of partial calls

The response transformer is fully buffered. Streaming a
`<function_call>` block requires holding tokens until the closing tag
arrives, then emitting a `tool_calls` delta in one shot — the §7.2.6
streaming roadmap addresses this. Today, `stream: true` is accepted on
the wire but the response is buffered server-side before
transformation.

## Known limits, deferred work

- **At-most-one not yet enforced on the response side** (Spec G8). The
  current code returns every successfully parsed block. The fix is a
  one-line trim to `toolCalls.slice(0, 1)` plus a content cleanup that
  re-inserts any subsequent blocks back as text or drops them; see the
  spec for the chosen policy.
- **Multi-turn synthetic tool follow-up not handled** (Spec G9). When
  the caller sends back a `role: "tool"` message with the result, the
  request transformer doesn't rewrite it into a convention the
  synthetic model can read. Synthetic tools are effectively
  single-turn today.
- **Tool-call IDs are unstable across turns** (Spec G9). A
  content-hash derivation would close the gap.
- **Mixed `content` + `tool_calls` from native providers** (Spec G13).
  The response transformer handles assistant messages whose content is
  a string; array-form content with both text and tool_calls is not
  specifically normalised.
- **No streaming.** Buffered only.
- **No constrained generation.** A small model that emits invalid JSON
  inside the block fails silently; we don't retry or repair.
- **No per-tool description padding.** Anthropic's "3-4 sentence
  descriptions" advice is not enforced — sparse caller schemas yield
  sparse synthetic prompts.
- **`tool_choice` not stripped on the native path** (Spec G11).
  Forced-choice requests can leak through to providers that reject
  them.

## Testing

```
tests/fixtures/requests/
  100-tools.ts              # tools-only variants:
                            #   single function, multiple, choice=auto,
                            #   choice=required, choice=named
  101-search-tools.ts       # tools + search
  110-tools-reasoning.ts    # tools + reasoning
  111-all.ts                # all three caps

tests/unit/
  100-tools.test.ts         # detect → validate → resolve → transform
  101-search-tools.test.ts
  110-tools-reasoning.test.ts
  111-all.test.ts

tests/integration/
  100-tools.integration.test.ts
  101-search-tools.integration.test.ts
  110-tools-reasoning.integration.test.ts
  111-all.integration.test.ts
```

The unit tests assert that a synthetic-tools transform removes every
`function`-typed entry from `tools[]`, deletes `tool_choice` whatever
its value, and that the system prompt grew by an amount that contains
the function names. They do not yet assert response-side reconstruction
in detail — Spec §7.2.1 calls out a `tests/unit/response/` matrix to
close that gap, including the at-most-one enforcement, malformed-JSON
fallback, and code-fence robustness.

The integration tests dispatch real requests against `gpt-4.1-nano`
and `gpt-4o-mini` (native), `o4-mini` (native + reasoning required),
and the Llama profiles (synthetic) and verify the response shape is
OpenAI-canonical regardless of which path produced it.

## References

- Hermes — [Function-calling format](https://github.com/NousResearch/Hermes-Function-Calling) and [Hermes-3 model card](https://huggingface.co/NousResearch/Hermes-3-Llama-3.1-8B) — `<tool_call>` tag pattern that this service mirrors.
- OpenAI — [Function calling](https://developers.openai.com/api/docs/guides/function-calling), [Parallel calls and tool_choice limits](https://community.openai.com/t/feature-request-guarantee-a-specific-tool-call-without-blocking-parallel-calls/1375231).
- Anthropic — [Tool use overview](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview), [How to implement tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use), [Use XML tags to structure your prompts](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/use-xml-tags).
- Meta — [Llama 3.2 tool calling](https://www.llama.com/docs/model-cards-and-prompt-formats/llama3_2/) ("Think very carefully before calling functions"), [Composio's Llama-3 tool-calling guide](https://composio.dev/content/tool-calling-in-llama-3-a-guide-to-build-agents).
- Yao et al. — [ReAct: Synergizing Reasoning and Acting in Language Models](https://arxiv.org/abs/2210.03629) (the agent-loop alternative this service intentionally does *not* implement).
- Liu et al. — [Lost in the Middle: How Language Models Use Long Contexts](https://arxiv.org/abs/2307.03172) (TACL 2024).
- Prompt Engineering Guide — [Function Calling with LLMs](https://www.promptingguide.ai/applications/function_calling).
- Boundary ML — [Schema-Aligned Parsing](https://boundaryml.com/blog/schema-aligned-parsing) (constrained generation alternative).
- Awesome LLM JSON — [Resource list](https://github.com/imaurer/awesome-llm-json) (broader landscape of structured-output approaches).
- EloquentComplete — [TECHNICAL_SPECIFICATION.md](../TECHNICAL_SPECIFICATION.md) §1a, §3.3 G8/G9/G11/G13, §5.4, §5.5, §7.2.1.
- EloquentComplete — [SEARCH.md](./SEARCH.md), [REASONING.md](./REASONING.md) (sister documents in this series).
