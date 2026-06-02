# Testing

EloquentComplete has a lot of tests (~1,800 at the time of writing, across
~45 files). They are not redundant — each layer of the pyramid owns a
specific class of assertion, and adding a new test means picking the
right layer rather than duplicating an existing one. This document is
the map.

The authoritative contract lives in `TECHNICAL_SPECIFICATION.md` §7
("Testing strategy"). This file describes how that contract is
realised on disk, and — just as importantly — how to keep it from
decaying.

## Two configs

```
npm test                         # vitest.config.ts
npm run test:integration         # vitest.integration.config.ts
```

`npm test` runs everything that does not touch the network:
`tests/{unit,contract,mocked,snapshot,property}/**`. It should pass
offline, on any machine, in a second or two, with no env vars.

`npm run test:integration` runs `tests/integration/**` and needs
`LITELLM_BASE_URL` and `LITELLM_MASTER_KEY` in `.env.local`. The Brave
and search-e2e integration tests additionally need `BRAVE_API_KEY` and
skip themselves silently if it's absent.

Integration is deliberately split off so that the default loop — run
`npm test` after every change — never depends on credentials or
remote availability.

## The pyramid

```
            ┌──────────────────────────────────┐
            │ tests/integration/               │  live LiteLLM
            │ narrow, credentialed             │  live Brave
            ├──────────────────────────────────┤
            │ tests/mocked/                    │  canned provider bodies
            │ undici MockAgent                 │  via MockAgent
            ├──────────────────────────────────┤
            │ tests/snapshot/                  │  locked regression
            │ fixture × profile × combo        │  of transform outputs
            ├──────────────────────────────────┤
            │ tests/property/                  │  fast-check invariants
            ├──────────────────────────────────┤
            │ tests/contract/                  │  outgoing-request shape
            │ full compatible matrix           │  across profiles
            ├──────────────────────────────────┤
            │ tests/unit/                      │  no network, no mocks
            │ detection / transforms / helpers │  pure functions
            └──────────────────────────────────┘
```

Every layer sits above all the layers listed below it, and each one
exists because the layers below it can't cheaply answer the question
it answers. The purpose of keeping them separate is so that each
layer can be exhaustive in its own axis without duplicating work.

### Layer ownership (who owns what assertion)

| Assertion class | Owning layer | File(s) |
|---|---|---|
| Capability **detection** from request fields | unit | `tests/unit/{000…111}.test.ts` |
| Capability **compatibility** per profile | unit | `tests/unit/{000…111}.test.ts` |
| `<function_call>` **parser edge cases** (malformed JSON, nested braces, code fences, multiple blocks, missing fields) | unit | `tests/unit/extraction.test.ts` |
| `<thinking>` extraction edge cases | unit | `tests/unit/response/010-reasoning.test.ts` |
| Simplified-surface contracts (`tool_choice` stripping, reasoning-level collapse, parallel-call collapse, `search_context_size` drop) | unit | `tests/unit/simplified-surface.test.ts`, `tests/unit/search/simplified-surface.test.ts` |
| Multi-turn synthetic-tool rewriting (G9) + stable IDs | unit | `tests/unit/multiturn.test.ts` |
| Message-shape preservation (array content, mixed assistant messages) | unit | `tests/unit/message-shapes.test.ts` |
| Upstream error → OpenAI envelope mapping | unit + mocked | `tests/unit/upstream-errors.test.ts`, `tests/mocked/upstream-errors.test.ts` |
| Search executor pipeline (query derivation, cache, Brave backend, formatting, injection safety) | unit | `tests/unit/search/*.test.ts` |
| §7.4 assertion helpers themselves | unit | `tests/unit/validators.test.ts` |
| **Outgoing request shape** (model rewrite, synthetic fields gone, `tool_choice` gone, native fields preserved, passthrough keys preserved) **across the full (fixture × compatible-profile) matrix** | contract | `tests/contract/request-shape.test.ts` |
| **Search pipeline contract** across real profiles | contract | `tests/contract/search-pipeline.test.ts` |
| **Locked transform outputs** (regression floor) | snapshot | `tests/snapshot/{request,response}-transforms.test.ts` |
| **Invariants** (round-trip, idempotency, at-most-one tool, extraction determinism) | property | `tests/property/invariants.test.ts` |
| **Provider response shapes** (Anthropic `tool_use`, DeepSeek `reasoning_content`, OpenAI parallel `tool_calls`, Gemini grounding, Perplexity citations, synthetic variants) via mocked upstream | mocked | `tests/mocked/response-shapes.test.ts` |
| **Upstream error mapping end-to-end** via mocked upstream | mocked | `tests/mocked/upstream-errors.test.ts` |
| **Live provider behavior** | integration | `tests/integration/**` |
| **Provider‑specific native response surface** (o‑series reasoning‑token usage, Perplexity citations, Gemini grounding, DeepSeek `reasoning_content`, Anthropic `tool_use` → `tool_calls`) | integration | `tests/integration/native-assertions.integration.test.ts` |

**If you are about to assert something, check this table first.** If
the assertion already has an owning layer, add it there — or if it
fits a different slice of the same layer, add it alongside the
existing owner. Don't sprinkle the same assertion across layers.

## The combo convention: `{000…111}`

Three bits, one per capability: `search | reasoning | tools`. Every
file whose name encodes a combo is talking about that exact subset
being *requested* by the caller:

```
000 → nothing
001 → search
010 → reasoning
011 → search + reasoning
100 → tools
101 → search + tools
110 → reasoning + tools
111 → everything
```

The suffix `-search`, `-reasoning-tools`, etc. is informational
only — the bits are the source of truth. This convention is used by:

- `tests/fixtures/requests/{000…111}.ts` — request fixture sets
- `tests/unit/{000…111}.test.ts` — request-side capability tests
- `tests/unit/response/{000…111}.test.ts` — response-side combo tests
- `tests/integration/{000…111}.integration.test.ts` — live tests

Eight combos × four locations = 32 files. When you add a new fixture
variant or assertion for a combo, put it in all four places if it
needs to exist at all four layers — but remember each file should
answer a different question (see "Layer ownership" above).

## Fixtures

```
tests/fixtures/
  model-profiles.ts            # 10 synthetic profiles covering
                               # constraint combinations
  real-models.ts               # profiles that exist in real LiteLLM
                               # deployments (used by integration +
                               # contract-search tests)
  requests/{000…111}.ts        # caller-shaped request variants per
                               # combo — multiple variants exercise
                               # different surface forms of the same
                               # logical request (e.g. web_search_options
                               # vs. tools:[{type:"web_search"}])
  responses/
    synthetic/*.ts             # what a non-capable model might emit
                               # (tool-single, tool-multiple,
                               # tool-malformed, tool-codefence,
                               # tool-missing-args, tool-nested-braces,
                               # reasoning-thinking, search-query-echo)
    native/*.ts                # what real providers emit
                               # (openai-tool-calls,
                               # openai-parallel-tool-calls,
                               # openai-o-series-reasoning,
                               # deepseek-reasoning-content,
                               # anthropic-tool-use, gemini-grounding,
                               # perplexity-citations,
                               # upstream-error-{400,429,500})
  conversations/*.ts           # multi-turn scenarios for G9
  search/queries.ts            # canned search queries + results
```

Fixture discipline:

- **Request fixtures** are OpenAI-shaped and capability-pure. A file
  at `requests/001-search.ts` exports only requests that, when fed to
  `detectCapabilities`, return `{search:true, reasoning:false, tools:false}`.
  This is verified by the combo unit tests.
- **Response fixtures** are labelled by the shape the model emitted,
  not by the flags that will be passed to `transformResponse`. The
  snapshot grid crosses each response fixture with every flag combo.
- **Profiles** in `model-profiles.ts` are synthetic and cover the
  `required` axis (optional / `true` / `false`). Profiles in
  `real-models.ts` are indexed by `model_id` that LiteLLM actually
  knows about.

When adding a fixture: put it with its siblings, export a named
constant, and — if it's a request — include it in the file's
`allVariants` map. The combo unit tests iterate `allVariants`
automatically.

## Helpers

`tests/helpers/validators.ts` owns the reusable assertion library.

- `validateRequestFixture(req)` — minimum structural sanity on a
  request fixture (`model`, `messages`).
- `assertSyntheticCapsRemoved(req, synthetic, { searchMode? })` — given
  the set of caps being synthesised, assert the request has no
  traces of them (web-search fields, `reasoning_effort`, function
  tools, `tool_choice`). `searchMode` can be `"stripped-only"` (default),
  `"injected"` (asserts the `<search_usage>` + `<search_results>`
  XML scaffold), or `"fallback"` (asserts the empty-results note).
- `validateResponse(resp)` — structural sanity on a response.
- `assertSyntheticResponseReconstructed(resp, synthetic)` — complement
  to the above: assert the response carries the canonical OpenAI
  surface for whichever synthetic caps were on (at most one
  `tool_calls`, no `<function_call>` leftovers, `finish_reason="tool_calls"`,
  no `<search_query>` echoes).
- `assertNoCoTLeak(resp)` — no `<thinking>`, `<reasoning>`, or
  `<search_query>` in user-visible content.
- `assertStableToolCallIds(resp, prior?)` — verifies the
  `call_synthetic_<12-hex>` format and, if a prior turn is supplied,
  that reused IDs carry identical `(name, arguments)`.
- `assertOpenAIErrorShape(body)` — error envelope structure.

`tests/helpers/mock-brave.ts` exposes `scriptedBraveBackend(...)`, a
drop-in replacement for `BraveBackend` in unit/contract tests.

`tests/helpers/mock-fetch.ts` + `tests/mocked/helpers/mock-litellm.ts`
wire undici's `MockAgent` for the `tests/mocked/` layer.

`tests/helpers/integration.ts` exposes `sendRequest(req)` which
`fetch`es `${LITELLM_BASE_URL}/v1/chat/completions` and maps non-2xx
responses through `mapUpstreamError`.

## Writing a new test — decision tree

```
Is it about a pure function (detect, transform, extraction, helper)?
├── YES → tests/unit/
│         ├── Parser/regex edge case for <function_call>?
│         │   → tests/unit/extraction.test.ts
│         ├── Reasoning extraction edge case?
│         │   → tests/unit/response/010-reasoning.test.ts
│         ├── One of the simplified-surface rules (§1a)?
│         │   → tests/unit/simplified-surface.test.ts
│         │     (or tests/unit/search/simplified-surface.test.ts for search)
│         ├── Search subsystem (query, cache, backend, format, inject)?
│         │   → tests/unit/search/*
│         ├── Multi-turn conversation rewriting (G9)?
│         │   → tests/unit/multiturn.test.ts
│         ├── Message shape (array content, mixed roles)?
│         │   → tests/unit/message-shapes.test.ts
│         ├── Error mapping function?
│         │   → tests/unit/upstream-errors.test.ts
│         └── Behavior of a specific cap combo?
│             → tests/unit/{combo}.test.ts (request side)
│               or tests/unit/response/{combo}.test.ts (response side)
│
└── NO. Does it care about the outgoing request SHAPE across profiles?
    ├── YES → tests/contract/
    │         ├── General request shape → request-shape.test.ts
    │         └── Search-specific pipeline → search-pipeline.test.ts
    │
    └── NO. Does it care about how we handle a specific UPSTREAM BODY?
        ├── YES → tests/mocked/
        │         ├── Happy-path provider bodies → response-shapes.test.ts
        │         └── Error-status bodies → upstream-errors.test.ts
        │
        └── NO. Is it an invariant (∀ inputs)?
            ├── YES → tests/property/invariants.test.ts
            │
            └── NO. Is it a regression-locking snapshot of a transform?
                ├── YES → tests/snapshot/{request,response}-transforms.test.ts
                │
                └── NO. It needs a live LiteLLM (or Brave) call.
                    → tests/integration/
```

If the test doesn't obviously fit anywhere, stop and re-read the spec
before inventing a new location. Usually the test belongs somewhere
that already exists.

## Intentional cross-layer coverage (not duplication)

Per spec §7.3, some assertions are deliberately proven at multiple
layers. When this happens there is always a reason:

- **Fixture × profile matrix** is exercised by unit (with synthetic
  profiles, proving cap semantics), contract (with both, proving
  request shape), snapshot (locking regression), and integration
  (with real models, proving live). Each layer adds a different
  kind of confidence.
- **G8 parallel-call collapse** is proven by `simplified-surface.test.ts`
  directly on `transformResponse` and again by
  `mocked/response-shapes.test.ts` through the MockAgent pipeline.
  Unit proves the rule; mocked proves it holds in situ.
- **Error mapping** is proven by `unit/upstream-errors.test.ts` on
  the pure function and again by `mocked/upstream-errors.test.ts`
  through `sendRequest`.
- **Search pipeline** is proven at unit (algorithm), contract (full
  matrix with scripted Brave), and integration (live Brave +
  LiteLLM).

What is **not** intentional: the same assertion on the same inputs
with the same helper in two unit files. The cleanup in April 2026
removed one such overlap — `assertSyntheticCapsRemoved` used to live
in both the unit combo files and the contract request-shape test,
with identical inputs and identical assertions. Contract owns it
now; the unit files fall back on the stronger
`detectCapabilities(transformed)` re-check, which implicitly asserts
the same thing.

## The simplified surface is enforced by tests, not by hope

Everything §1a of the spec calls deliberately out of scope is locked
down by a test, at more than one layer:

| Rule | Enforcement |
|---|---|
| `tool_choice` is always stripped | `unit/simplified-surface.test.ts` G11, `contract/request-shape.test.ts` |
| `reasoning_effort` level collapses | `unit/simplified-surface.test.ts` |
| `reasoning_effort: "none"` ≡ absent | `unit/simplified-surface.test.ts` |
| Parallel `tool_calls` collapse to first | `unit/simplified-surface.test.ts` G8, `mocked/response-shapes.test.ts`, `property/invariants.test.ts` |
| `search_context_size` not surfaced | `unit/simplified-surface.test.ts`, `unit/search/simplified-surface.test.ts` |
| Multiple `<function_call>` blocks → first only | `unit/extraction.test.ts`, `unit/response/100-tools.test.ts`, `property/invariants.test.ts` |

If you add a feature that relaxes one of these, you will break tests
in several layers simultaneously. That's the point.

## Snapshots

```
npm test -- -u           # regenerate
npm test                 # verify
```

Snapshots exist as a regression floor, not as documentation of
desired behaviour. Review the diff when you regenerate; if a
snapshot change was not intentional, don't commit the update. The
snapshot layer currently locks ~230 outputs (150 request × profile
pairs, 80 response × flag-combo cells).

## Integration

Live tests are slow, credentialed, and flaky by their nature. They
are not part of the default loop. Run them before landing changes to
production code paths that touch dispatch, provider normalisation,
or the search executor's live behaviour.

- `tests/integration/{000…111}.integration.test.ts` — every combo
  against every compatible real profile.
- `tests/integration/search-brave.integration.test.ts` — Brave API
  only; skipped without `BRAVE_API_KEY`.
- `tests/integration/search-e2e.integration.test.ts` — Brave +
  LiteLLM; skipped without both credentials.

Expect occasional flakes from provider-side latency or rate limits.
Rerun; investigate if it persists.

## Maintenance discipline

- New assertion in the wrong layer? Move it; leave a one-line
  comment in the original site pointing to the new owner.
- New fixture? Put it with its siblings, export it from the file's
  collection, run the full suite to surface any implicit couplings
  (the combo unit tests and snapshot grid auto-enumerate).
- Snapshot churn after a refactor? Diff carefully. Don't `-u` without
  reading every hunk.
- New provider quirk? It belongs in `tests/mocked/response-shapes.test.ts`
  with a fixture under `tests/fixtures/responses/native/`, and a
  sibling live assertion in `tests/integration/native-assertions.*`
  (spec §7.2.7) once that file exists.
- Never rewrite a unit test to escape a failure by loosening the
  assertion. If the behaviour genuinely changed, update the spec
  first, then the test.

The test suite is the enforcement mechanism for the product
contract. Treat it that way.
