import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  detectCapabilities,
  resolveFlags,
  resolveNeeded,
} from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../src/types.js";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const arbCapFlags: fc.Arbitrary<CapabilityFlags> = fc.record({
  search: fc.boolean(),
  reasoning: fc.boolean(),
  tools: fc.boolean(),
});

const arbReasoningEffort = fc.constantFrom(
  "none",
  "low",
  "medium",
  "high"
) as fc.Arbitrary<"none" | "low" | "medium" | "high">;

const arbFunctionTool = fc.record({
  type: fc.constant("function" as const),
  function: fc.record({
    name: fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/),
    description: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
    parameters: fc.option(
      fc.constant({
        type: "object",
        properties: { x: { type: "string" } },
      }),
      { nil: undefined }
    ),
  }),
});

const arbWebSearchTool = fc.record({
  type: fc.constant("web_search" as const),
  search_context_size: fc.option(
    fc.constantFrom("low", "medium", "high"),
    { nil: undefined }
  ) as fc.Arbitrary<"low" | "medium" | "high" | undefined>,
});

const arbTool = fc.oneof(arbFunctionTool, arbWebSearchTool);

const arbMessage = fc.record({
  role: fc.constantFrom("user", "system") as fc.Arbitrary<"user" | "system">,
  content: fc.string({ minLength: 1, maxLength: 60 }),
});

const arbRequest: fc.Arbitrary<ChatCompletionRequest> = fc.record({
  model: fc.constant("test-model"),
  messages: fc.array(arbMessage, { minLength: 1, maxLength: 4 }).map((msgs) => {
    // Guarantee at least one user message so synthetic-reasoning suffix has a
    // place to land.
    if (msgs.some((m) => m.role === "user")) return msgs;
    return [...msgs, { role: "user" as const, content: "go" }];
  }),
  tools: fc.option(fc.array(arbTool, { minLength: 0, maxLength: 3 }), {
    nil: undefined,
  }),
  reasoning_effort: fc.option(arbReasoningEffort, { nil: undefined }),
  web_search_options: fc.option(
    fc.record({
      search_context_size: fc.constantFrom("low", "medium", "high") as fc.Arbitrary<
        "low" | "medium" | "high"
      >,
    }),
    { nil: undefined }
  ),
});

const arbToolCall = fc.record({
  id: fc.stringMatching(/^call_[a-z0-9]{4,12}$/),
  type: fc.constant("function" as const),
  function: fc.record({
    name: fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/),
    arguments: fc.constant("{}"),
  }),
});

const arbResponse: fc.Arbitrary<ChatCompletionResponse> = fc.record({
  id: fc.constant("resp"),
  object: fc.constant("chat.completion"),
  created: fc.constant(0),
  model: fc.constant("m"),
  choices: fc.array(
    fc.record({
      index: fc.constant(0),
      message: fc.record({
        role: fc.constant("assistant" as const),
        content: fc.string({ maxLength: 60 }),
        tool_calls: fc.option(
          fc.array(arbToolCall, { minLength: 0, maxLength: 4 }),
          { nil: undefined }
        ),
      }),
      finish_reason: fc.constantFrom("stop", "tool_calls", "length"),
    }),
    { minLength: 1, maxLength: 2 }
  ),
});

const arbAnyString = fc.string({ maxLength: 200 });

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

describe("property — request/response invariants (fast-check)", () => {
  it("round-trip invariance: detect(transform(r)) ⊆ requested AND native (modulo synthetic erasure)", () => {
    fc.assert(
      fc.property(arbRequest, arbCapFlags, (request, native) => {
        const requested = detectCapabilities(request);
        const transformed = transformRequest(request, native, requested);
        const redetected = detectCapabilities(transformed);

        // For each cap, the redetected value must equal the original requested
        // value when the model supports it natively, and be `false` when it
        // had to be synthesised.
        for (const cap of ["search", "reasoning", "tools"] as const) {
          const expected = requested[cap] && native[cap];
          expect(redetected[cap]).toBe(expected);
        }
      }),
      { numRuns: 200 }
    );
  });

  it("idempotency: transformRequest twice == once", () => {
    fc.assert(
      fc.property(arbRequest, arbCapFlags, (request, native) => {
        const requested = detectCapabilities(request);
        const once = transformRequest(request, native, requested);
        // After transformation, the synthetic flags should be cleared (native
        // path on the second call).
        const newRequested = detectCapabilities(once);
        const twice = transformRequest(once, native, newRequested);
        expect(twice).toEqual(once);
      }),
      { numRuns: 200 }
    );
  });

  it("at-most-one tool: transformed responses never carry > 1 tool_calls per choice", () => {
    fc.assert(
      fc.property(arbResponse, arbCapFlags, (response, synthetic) => {
        const out = transformResponse(response, synthetic);
        for (const choice of out.choices) {
          const len = choice.message.tool_calls?.length ?? 0;
          expect(len).toBeLessThanOrEqual(1);
        }
      }),
      { numRuns: 200 }
    );
  });

  it("extraction determinism: same input → same tool_calls; never throws", () => {
    fc.assert(
      fc.property(arbAnyString, (text) => {
        const wrap = (): ChatCompletionResponse => ({
          id: "p",
          object: "chat.completion",
          created: 0,
          model: "m",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: text },
              finish_reason: "stop",
            },
          ],
        });
        const synthetic: CapabilityFlags = {
          search: false,
          reasoning: false,
          tools: true,
        };
        let a: unknown;
        let b: unknown;
        expect(() => {
          a = transformResponse(wrap(), synthetic).choices[0].message.tool_calls;
          b = transformResponse(wrap(), synthetic).choices[0].message.tool_calls;
        }).not.toThrow();
        expect(a).toEqual(b);
      }),
      { numRuns: 200 }
    );
  });

  it("native-shape preservation: transformResponse(_, all-false) is structurally identical when no parallel tool_calls", () => {
    fc.assert(
      fc.property(arbResponse, (response) => {
        // Pre-trim the input to honour the simplified-surface contract so the
        // identity invariant is well-defined.
        const trimmed: ChatCompletionResponse = {
          ...response,
          choices: response.choices.map((c) => ({
            ...c,
            message: c.message.tool_calls
              ? {
                  ...c.message,
                  tool_calls: c.message.tool_calls.slice(0, 1),
                }
              : c.message,
          })),
        };
        const out = transformResponse(trimmed, {
          search: false,
          reasoning: false,
          tools: false,
        });
        expect(out).toEqual(trimmed);
      }),
      { numRuns: 200 }
    );
  });

  it("resolveNeeded matches synthetic erasure performed by transformRequest", () => {
    fc.assert(
      fc.property(arbRequest, arbCapFlags, (request, native) => {
        const requested = detectCapabilities(request);
        const needed = resolveNeeded(requested, native);
        const transformed = transformRequest(request, native, requested);
        // After the transform, no synthetic field for a "needed" cap should
        // remain detectable.
        const redetected = detectCapabilities(transformed);
        if (needed.search) expect(redetected.search).toBe(false);
        if (needed.reasoning) expect(redetected.reasoning).toBe(false);
        if (needed.tools) expect(redetected.tools).toBe(false);
        // tool_choice is always stripped (G11).
        expect(transformed.tool_choice).toBeUndefined();
      }),
      { numRuns: 200 }
    );
  });
});

// Avoid an unused-import warning when resolveFlags is not exercised directly.
void resolveFlags;
