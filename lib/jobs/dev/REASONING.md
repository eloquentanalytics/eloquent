# Synthetic Reasoning

## What it is

Callers speak OpenAI. Some models they talk to don't have a reasoning
mode. When the caller asks for reasoning against such a model,
EloquentComplete nudges that model into spending more tokens deliberating
before it answers. That nudge is "synthetic reasoning" and it lives
inside `transformRequest` (`src/transform/request.ts`).

The switch is boolean (per §1a of `TECHNICAL_SPECIFICATION.md`). Either
reasoning is on or it isn't. There is no `low`/`medium`/`high` knob on
the wire; any non-`none` `reasoning_effort` collapses to "on" and any
"on" state collapses to a single recipe.

## Activation

```
requested.reasoning ← request.reasoning_effort && request.reasoning_effort !== "none"
native.reasoning    ← profile.native.reasoning
synthetic           ← requested.reasoning && !native.reasoning
```

`transformRequest` runs the synthetic branch only when `synthetic` is
true. If the model handles reasoning natively, the service collapses the
request's effort level to the provider's "high" equivalent (or omits
reasoning config when the switch is off) and lets the provider do the
work. If the caller never asked, nothing happens.

## Pipeline

```
caller request
   │
   ▼
detectCapabilities + resolveFlags        src/capabilities.ts
   │ (reasoning collapses to boolean here)
   ▼
applySyntheticSearch                     src/search/executor.ts
   (no-op for reasoning)
   │
   ▼
transformRequest                         src/transform/request.ts
   ├── delete request.reasoning_effort       ── caller's level is dropped
   ├── set max_tokens = 16384                ── room for the chain to land
   └── append trigger to last user message   ── Kojima phrase + <thinking> scaffold
   │
   ▼
LiteLLM dispatch
   │
   ▼
transformResponse                        src/transform/response.ts
   └── extract <thinking>…</thinking>        ── lifted into message.reasoning_content
```

Four steps. No system-prompt rewriting, no tool definitions beyond a
single `<thinking>` scaffold next to the question. The whole point of
the binary surface is that turning reasoning on costs the service four
lines of work.

## The injection

### Strip the level

```
delete request.reasoning_effort;
```

`reasoning_effort` is an OpenAI o-series field. Sent to a non-reasoning
model it either errors or is ignored. We drop it unconditionally on the
synthetic path. The caller's chosen level (`low`/`medium`/`high`) is
not preserved — per §1a there is one synthetic recipe, not three.

### Reserve a token budget

```
request.max_tokens = 16384;
```

A chain of thought that fits in 100 tokens is not a chain of thought.
16384 is large enough to host a multi-paragraph deliberation followed
by a substantive answer for any normal question, while staying inside
the context window of every model on the real-models list. Callers
that supplied their own `max_tokens` get overridden — by asking for
reasoning they have asked for room to reason.

### Append the trigger

```
... append "Let's think step by step. Put your reasoning inside
    <thinking>...</thinking> tags, then give your final answer."
    to the last user message ...
```

Two sentences, on the last user message, immediately adjacent to the
question it is meant to influence. The first is the
[Kojima et al.](https://arxiv.org/abs/2205.11916) zero-shot trigger
that lifts non-reasoning models into chain-of-thought behaviour. The
second is the scaffold that lets `transformResponse` cleanly separate
the chain-of-thought from the answer on the return path.

## Decision log

### A Kojima-style zero-shot trigger, not a custom prompt

[Kojima et al. 2022 (NeurIPS)](https://arxiv.org/abs/2205.11916) showed
that a single phrase — "Let's think step by step." — appended to a
prompt is enough to lift a large language model from non-reasoning
behaviour to chain-of-thought behaviour, with no in-context examples.
Their paper sweeps a dozen alternative phrasings ("Let's solve this
problem by splitting it into steps", "Let's think about this
logically", and so on) and lands on this exact wording as the most
reliable across arithmetic, symbolic, and commonsense benchmarks.

Every richer technique surveyed in the literature —
[Plan-and-Solve](https://arxiv.org/abs/2305.04091), self-consistency,
tree-of-thoughts, ReAct — is either an extension of Kojima's trigger
or a replacement that requires multiple model calls per turn. The
binary surface in §1a is incompatible with multi-call techniques, so
we stay at the foundational rung. The
[Prompt Engineering Guide](https://www.promptingguide.ai/techniques/cot)
treats this trigger as the canonical zero-shot CoT entry point.

### Trigger goes on the last user message, not in a system prompt

Same reasoning as the search prelude (`dev/SEARCH.md`): the
[Lost in the Middle](https://arxiv.org/abs/2307.03172) finding shows
attention is strongest at the beginning and end of the context window,
and a CoT trigger has to land *adjacent to the question it modifies*
to fire reliably. A "you are a careful reasoner" system message many
turns earlier is too far from the actual question by the time the model
generates its first token.

This also keeps the service's mutations physically next to the user
content they affect, which is easier to reason about when debugging an
unexpected response than scanning a system prompt that grew several
injections ago.

### Binary on/off, not graded effort

The simplified surface (§1a) treats reasoning the way it treats search
and tools — a single switch with one fixed behaviour. We do not expose
`low`/`medium`/`high` because:

1. A non-reasoning model has no internal "effort dial". The trigger
   either fires CoT behaviour or it doesn't; there is no continuous
   variable to map a level onto.
2. Even native reasoning models disagree about what the levels mean.
   OpenAI's `reasoning_effort` documents
   ([Reasoning models](https://platform.openai.com/docs/guides/reasoning))
   `none`/`minimal`/`low`/`medium`/`high`/`xhigh` depending on the
   model. Anthropic's Claude exposes a separate
   [`budget_tokens`](https://docs.claude.com/en/docs/build-with-claude/extended-thinking)
   measured in tokens, not levels, plus an
   [effort parameter](https://platform.claude.com/docs/en/build-with-claude/effort)
   with `low`/`medium`/`high`/`max`. DeepSeek surfaces
   [`reasoning_content`](https://api-docs.deepseek.com/guides/reasoning_model)
   without a graded knob at all.
3. Callers that want sub-budget control are better served by talking
   to the provider directly. The service's job is to make heterogeneous
   providers look uniform, not to invent a portable abstraction over
   incompatible knobs.

For native reasoning models, the service collapses any "on" request to
the provider's high-effort equivalent (e.g.
`reasoning_effort: "high"` for o-series, the default extended-thinking
budget for Claude). For non-reasoning models, "on" means the trigger
fires.

### `max_tokens = 16384`, fixed

A chain of thought needs somewhere to live. Token-budget studies
([Token-Budget-Aware LLM Reasoning](https://arxiv.org/html/2412.18547v1))
show that under-budgeted CoT loses its accuracy gains, while
over-budgeted CoT shows
[diminishing returns past a model-specific knee](https://docs.claude.com/en/docs/build-with-claude/extended-thinking).
16384 is comfortably above the knee for the questions a chat caller
typically asks and well inside the context budget of every real model
on the list, including the 8B Llamas. It is a conservative default,
not a tuned one.

We override the caller's `max_tokens` deliberately — if you asked for
reasoning, you asked for room to reason. A 256-token cap with reasoning
on would produce truncated thinking and no answer, which is a worse
failure mode than spending more tokens than the caller anticipated.

### `<thinking>` tags and response-side extraction

The trigger asks the model to wrap its reasoning in `<thinking>…</thinking>`
tags, then provide its answer afterwards. On the return path
`transformResponse` lifts each `<thinking>` block out of `content` into
`message.reasoning_content`, mirroring DeepSeek's native sidecar field.

The scaffold is minimal — one tag pair, only on the user turn — so it
stays close to the Kojima trigger rather than drifting into the richer
Anthropic-style
[chain-of-thought](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-of-thought)
prompt. We inherit two trade-offs from that choice:

1. **Small-model reliability.** A Llama-3-8B does not always respect
   tag boundaries; if the closing `</thinking>` is missing, extraction
   is a no-op and the raw block stays in `content`. That's a better
   failure mode than a half-extraction and easier to reason about than
   a regex that forgives unterminated blocks.
2. **No `<answer>` tag.** The trigger deliberately does *not* ask for a
   second scaffold around the answer. Two tag pairs roughly double the
   compliance burden on the model for no gain — the residual text
   after the `<thinking>` block is already the answer.

Field shape: `message.reasoning_content: string`. Chosen to match
DeepSeek's existing `reasoning_content` sidecar, which is what LiteLLM
already canonicalises for native reasoning responses. Callers that
consume either shape get one field to read.

Native reasoning models are untouched — the extraction branch is gated
on `synthetic.reasoning === true`, so DeepSeek's `reasoning_content`
and the o-series' hidden reasoning-token accounting both pass through
verbatim.

### No multi-call techniques

Self-consistency
([Wang et al.](https://arxiv.org/abs/2203.11171)) samples N chains and
takes a majority vote. Tree-of-thoughts
([Yao et al.](https://arxiv.org/abs/2305.10601)) explores a search
graph of partial reasoning steps. Both materially improve hard-task
accuracy. Both also multiply latency and cost by N.

The binary surface forbids per-call N as a knob, and the service's
contract is "one caller request → one upstream call." Anything
multi-pass would have to live in a separate, higher-level mode and is
out of scope.

### Trigger fires regardless of model size

[Wei et al.](https://arxiv.org/abs/2201.11903) and Kojima report that
emergent CoT behaviour requires roughly 100B+ parameter models — on
smaller models the trigger sometimes *reduces* accuracy by chasing
spurious step patterns. We fire the trigger anyway on small models
(Llama-3-8B, Llama-3.2-3B) because:

1. The downside is bounded. The model produces a slightly longer
   answer; it does not crash.
2. The service has no reliable way to discriminate "this model is too
   small for CoT" at runtime. Parameter counts are not in the
   profile, and the line between "benefits" and "regresses" is
   model-family-specific.
3. The caller asked for reasoning. Honouring the request lossily is
   better than silently dropping it.

Operators who care about small-model accuracy should configure those
models with `required.reasoning = false` so reasoning requests are
rejected at the compatibility layer rather than degraded silently.

### Native dispatch enforces the same simplified contract

When the model supports reasoning natively, the service still sanitises:

- Drops `reasoning_effort` if the value is `"none"`.
- Maps any non-`none` value to the provider's "high" equivalent.
- Leaves `max_tokens` alone (the provider has its own budget knobs:
  Anthropic's `budget_tokens`, OpenAI's hidden reasoning_token
  accounting).

This means a caller cannot accidentally get `low` reasoning on one
provider and `high` on another by passing the same `reasoning_effort`
value. Either reasoning is on (high) or off (omitted).

## Known limits, deferred work

- **No native-provider mapping table.** "Map any non-none effort to
  the provider's high equivalent" is implemented as `reasoning_effort:
  "high"` for OpenAI o-series and not yet for Anthropic extended
  thinking budget tokens or DeepSeek thinking-mode flags. Spec G14
  bucket.
- **Streaming extraction.** The `<thinking>` extractor is synchronous
  and assumes a fully-buffered response. A streaming SSE parser that
  respects `<thinking>` boundaries across chunks is tracked under
  §7.2.6 (G5) and lands with the streaming work.
- **No streaming.** Synthetic reasoning is fully buffered; an SSE
  parser that respects `<thinking>` boundaries is in §7.2.6.
- **No small-model gate.** The trigger fires on Llama-3-8B even
  though the literature suggests CoT can hurt at that scale. The
  pragmatic stance is documented above; the principled fix is a
  per-profile capability flag and an explicit reject path.
- **`max_tokens` override is silent.** Callers who set their own
  `max_tokens` and also asked for reasoning have it replaced without
  warning. Once the service emits structured warnings (separate task)
  this should surface in `response.warnings`.

## Testing

Reasoning lives in the same matrix as the other capabilities. The
relevant fixtures and assertions are already in place:

```
tests/fixtures/requests/
  010-reasoning.ts          # reasoning-only variants
  011-search-reasoning.ts   # reasoning + search
  110-tools-reasoning.ts    # reasoning + tools
  111-all.ts                # all three

tests/unit/
  010-reasoning.test.ts     # request transform shape
  011-search-reasoning.test.ts
  110-tools-reasoning.test.ts
  111-all.test.ts

tests/integration/
  010-reasoning.integration.test.ts
  011-search-reasoning.integration.test.ts
  110-tools-reasoning.integration.test.ts
  111-all.integration.test.ts
```

The unit tests assert that synthetic-reasoning requests have
`reasoning_effort` removed, `max_tokens` set, and the trigger appended
to the last user message; they assert that native-reasoning requests
have the level collapsed but the field preserved. The integration
tests dispatch real requests against o4-mini (native), gpt-4.1-nano
(synthetic), and the Llama profiles (synthetic, smaller scale) and
verify the response shape is OpenAI-canonical.

When response-side extraction lands the matrix gains
`tests/unit/response/010…111.test.ts` per §7.2.1 of the spec.

## References

- Kojima et al. — [Large Language Models are Zero-Shot Reasoners](https://arxiv.org/abs/2205.11916) (NeurIPS 2022) — origin of the "Let's think step by step." trigger.
- Wei et al. — [Chain-of-Thought Prompting Elicits Reasoning in Large Language Models](https://arxiv.org/abs/2201.11903) (NeurIPS 2022) — few-shot CoT, model-size emergence finding.
- Wang et al. — [Self-Consistency Improves Chain of Thought Reasoning](https://arxiv.org/abs/2203.11171) — multi-sample majority-vote alternative.
- Yao et al. — [Tree of Thoughts: Deliberate Problem Solving with Large Language Models](https://arxiv.org/abs/2305.10601).
- Wang et al. — [Plan-and-Solve Prompting](https://arxiv.org/abs/2305.04091).
- Liu et al. — [Lost in the Middle: How Language Models Use Long Contexts](https://arxiv.org/abs/2307.03172) (TACL 2024).
- Han et al. — [Token-Budget-Aware LLM Reasoning](https://arxiv.org/html/2412.18547v1).
- Anthropic — [Let Claude think (chain of thought prompting)](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-of-thought) and [Use XML tags to structure your prompts](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/use-xml-tags).
- Anthropic — [Building with extended thinking](https://docs.claude.com/en/docs/build-with-claude/extended-thinking) and the [effort parameter](https://platform.claude.com/docs/en/build-with-claude/effort).
- OpenAI — [Reasoning models](https://platform.openai.com/docs/guides/reasoning) and [Reasoning best practices](https://developers.openai.com/api/docs/guides/reasoning-best-practices).
- DeepSeek — [Reasoning Model (deepseek-reasoner)](https://api-docs.deepseek.com/guides/reasoning_model) and [Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode).
- Helicone — [How to Prompt Thinking Models like DeepSeek R1 and OpenAI o3](https://www.helicone.ai/blog/prompt-thinking-models).
- Prompt Engineering Guide — [Chain-of-Thought Prompting](https://www.promptingguide.ai/techniques/cot).
- EloquentComplete — [TECHNICAL_SPECIFICATION.md](../TECHNICAL_SPECIFICATION.md) §1a, §3.3 G7, §5.4, §5.5, §7.2.1.
