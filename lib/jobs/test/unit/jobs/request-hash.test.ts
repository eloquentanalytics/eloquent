import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { hashRequest } from "../../../src/jobs.js";
import type { ChatCompletionRequest } from "../../../src/types.js";

/**
 * §5.3.3 of lib/jobs/spec/SPEC.md — `request_hash` is a SHA-256 hex digest
 * of the canonically-ordered request JSON. "Canonically ordered" means
 * recursive deep key sort: object keys are sorted (Unicode code-point order)
 * at EVERY nesting depth; array element order is preserved as semantically
 * significant. The pre-fix implementation passed `Object.keys(request).sort()`
 * as JSON.stringify's REPLACER (an allowlist of top-level keys), which acted
 * at every nesting level and silently dropped all keys not present at the
 * top level — causing structurally different bodies to produce the same hash.
 * The fix recursively sorts every object's keys before stringifying (no
 * replacer argument, so no key is ever dropped).
 */
describe("hashRequest — canonical ordering (§5.10)", () => {
  it("produces the same hash regardless of TOP-LEVEL key order", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [{ role: "user", content: "hi" }],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("produces the same hash regardless of NESTED-OBJECT key order", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 5 },
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { max_results: 5, provider: "brave" },
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("produces the same hash for deeply nested objects with permuted key order", () => {
    const a = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "hi",
          metadata: { lang: "en", region: "us", priority: 1 },
        },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [
        {
          metadata: { priority: 1, region: "us", lang: "en" },
          content: "hi",
          role: "user",
        },
      ],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("preserves array element order (arrays are NOT sorted)", () => {
    const a = {
      model: "m",
      messages: [
        { role: "user", content: "first" },
        { role: "user", content: "second" },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [
        { role: "user", content: "second" },
        { role: "user", content: "first" },
      ],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("produces different hashes when nested VALUES differ (not just key order)", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 5 },
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 6 },
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("treats keys present in only one body as a real difference (no allowlist truncation)", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.7,
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("hashes arrays of objects the same regardless of key order within each element", () => {
    // tools[] is the canonical real-world case: each tool definition is an object
    // with nested keys. Two clients encoding the same tool list with different
    // key ordering inside each tool object must produce the same request_hash.
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { type: "function", function: { name: "search", description: "web search" } },
        { type: "function", function: { name: "calc", description: "calculator" } },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { function: { description: "web search", name: "search" }, type: "function" },
        { function: { description: "calculator", name: "calc" }, type: "function" },
      ],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("detects value differences inside arrays of objects (nested content is not dropped)", () => {
    // Regression guard for the pre-fix JSON.stringify replacer that used an
    // allowlist of top-level keys. That replacer silently dropped all nested
    // keys (including function.name inside tools[]), making structurally
    // different requests hash identically — a catastrophic idempotency collision.
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "alpha", description: "first" } }],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "beta", description: "second" } }],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("handles triple-level nesting: keys permuted at every level hash equally", () => {
    const a = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "hi",
          tool_calls: [
            {
              id: "tc1",
              type: "function",
              function: { name: "foo", arguments: '{"z":1,"a":2}' },
            },
          ],
        },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [
        {
          tool_calls: [
            {
              function: { arguments: '{"z":1,"a":2}', name: "foo" },
              type: "function",
              id: "tc1",
            },
          ],
          content: "hi",
          role: "user",
        },
      ],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });
});

// ---------------------------------------------------------------------------
// §5.3.3 property invariants — fast-check generated inputs
// ---------------------------------------------------------------------------
//
// These four property suites pin the algorithmic contracts of canonicalize()
// and hashRequest() against randomly-generated inputs, complementing the
// table-driven cases above. fast-check is already a devDependency.
//
// Helper: build a permuted copy of a (possibly-nested) object tree by
// reversing the insertion order of every object's keys at every level.
// This is the canonical "worst-case" permutation: if canonicalize() only
// sorted top-level keys the nested permutation would produce a different
// hash, so any bug in the recursive walk is caught deterministically.

function deepReverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepReverseKeys);
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).reverse();
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      out[k] = deepReverseKeys((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

// Arbitraries ----------------------------------------------------------

/**
 * A JSON-serialisable scalar: string, number, boolean, or null.
 * We stay away from undefined and symbols (not JSON-safe).
 */
const jsonScalar = fc.oneof(
  fc.string({ maxLength: 20 }),
  fc.float({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
  fc.constant(null),
);

/**
 * A depth-limited JSON-serialisable value (object | array | scalar).
 * Built with fc.letrec (the fast-check v4 API for self-referential
 * arbitraries) so the recursion is guarded by the library's depth
 * controls rather than a manual depth counter.
 */
const jsonTree: fc.Arbitrary<unknown> = fc
  .letrec((tie) => ({
    tree: fc.oneof(
      { depthIdentifier: "tree", maxDepth: 3 },
      jsonScalar,
      fc.array(tie("tree"), { maxLength: 4 }),
      fc.dictionary(
        fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s.length > 0),
        tie("tree"),
        { maxKeys: 5 },
      ),
    ),
  }))
  .tree;

/**
 * A synthetic ChatCompletionRequest-shaped object with at least `model` and
 * `messages`, plus optional extra keys whose values are nested JSON trees.
 * Typed as `unknown` to avoid TS narrowing the cast.
 */
const syntheticRequest: fc.Arbitrary<unknown> = fc
  .record({
    model: fc.string({ minLength: 1, maxLength: 20 }),
    messages: fc.array(
      fc.record({
        role: fc.constantFrom("user", "assistant", "system"),
        content: fc.string({ maxLength: 50 }),
      }),
      { minLength: 1, maxLength: 4 },
    ),
    extra: fc.option(jsonTree, { nil: undefined }),
  })
  .map(({ model, messages, extra }) => {
    const req: Record<string, unknown> = { model, messages };
    if (extra !== undefined) req["extra"] = extra;
    return req;
  });

// -----------------------------------------------------------------------
// Property 1 — Determinism: repeated calls on the same object are equal
// -----------------------------------------------------------------------

describe("hashRequest property — determinism (§5.3.3)", () => {
  it("hashRequest(x) === hashRequest(x) for any generated request", () => {
    fc.assert(
      fc.property(syntheticRequest, (req) => {
        const r = req as ChatCompletionRequest;
        expect(hashRequest(r)).toBe(hashRequest(r));
      }),
      { numRuns: 200 },
    );
  });

  it("two structurally-equal objects built independently produce the same hash", () => {
    // Build two independent JS objects from the same source data via
    // JSON round-trip so they have different object identity.
    fc.assert(
      fc.property(syntheticRequest, (req) => {
        const copy = JSON.parse(JSON.stringify(req)) as ChatCompletionRequest;
        expect(hashRequest(req as ChatCompletionRequest)).toBe(hashRequest(copy));
      }),
      { numRuns: 200 },
    );
  });
});

// -----------------------------------------------------------------------
// Property 2 — Key-order stability: any key permutation at any depth ≡ same hash
// -----------------------------------------------------------------------

describe("hashRequest property — key-order stability (§5.3.3)", () => {
  it("reversing key insertion order at every nesting level yields the same hash", () => {
    fc.assert(
      fc.property(syntheticRequest, (req) => {
        const permuted = deepReverseKeys(req) as ChatCompletionRequest;
        expect(hashRequest(req as ChatCompletionRequest)).toBe(hashRequest(permuted));
      }),
      { numRuns: 200 },
    );
  });

  it("randomly shuffled key order at the top level yields the same hash", () => {
    // Take a generated request and re-insert its top-level keys in a
    // deterministically shuffled order (rotate by half the key count).
    fc.assert(
      fc.property(syntheticRequest, (req) => {
        const original = req as Record<string, unknown>;
        const keys = Object.keys(original);
        const rotated: Record<string, unknown> = {};
        const mid = Math.floor(keys.length / 2);
        for (const k of [...keys.slice(mid), ...keys.slice(0, mid)]) {
          rotated[k] = original[k];
        }
        expect(hashRequest(original as ChatCompletionRequest)).toBe(
          hashRequest(rotated as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });
});

// -----------------------------------------------------------------------
// Property 3 — Array-order significance: reordering array elements ≠ same hash
// -----------------------------------------------------------------------

describe("hashRequest property — array-order significance (§5.3.3)", () => {
  it("swapping two distinct messages produces a different hash", () => {
    // Generate requests with exactly two messages whose content differs.
    const twoDistinctMessages = fc
      .tuple(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.string({ minLength: 1, maxLength: 30 }),
      )
      .filter(([a, b]) => a !== b)
      .map(([first, second]) => ({
        model: "m",
        messages: [
          { role: "user" as const, content: first },
          { role: "user" as const, content: second },
        ],
      }));

    fc.assert(
      fc.property(twoDistinctMessages, (req) => {
        const reversed = {
          ...req,
          messages: [...req.messages].reverse(),
        };
        expect(hashRequest(req as unknown as ChatCompletionRequest)).not.toBe(
          hashRequest(reversed as unknown as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("swapping two distinct tool objects in tools[] produces a different hash", () => {
    const twoDistinctTools = fc
      .tuple(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
      )
      .filter(([a, b]) => a !== b)
      .map(([nameA, nameB]) => ({
        model: "m",
        messages: [{ role: "user" as const, content: "hi" }],
        tools: [
          { type: "function", function: { name: nameA, description: "first" } },
          { type: "function", function: { name: nameB, description: "second" } },
        ],
      }));

    fc.assert(
      fc.property(twoDistinctTools, (req) => {
        const reversed = { ...req, tools: [...req.tools].reverse() };
        expect(hashRequest(req as unknown as ChatCompletionRequest)).not.toBe(
          hashRequest(reversed as unknown as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });
});

// -----------------------------------------------------------------------
// Property 4 — Distinct hashes on meaningful diffs (no collision on real changes)
// -----------------------------------------------------------------------

describe("hashRequest property — distinct hashes on meaningful diffs (§5.3.3)", () => {
  it("mutating any nested string value always changes the hash", () => {
    // Generate a request that has at least one message, then mutate the
    // first message's content by appending a non-empty suffix.
    const suffix = fc.string({ minLength: 1, maxLength: 10 });
    fc.assert(
      fc.property(syntheticRequest, suffix, (req, sfx) => {
        const original = req as Record<string, unknown>;
        const msgs = original["messages"] as Array<{ role: string; content: string }>;
        const mutated: Record<string, unknown> = {
          ...original,
          messages: [
            { ...msgs[0], content: msgs[0].content + sfx },
            ...msgs.slice(1),
          ],
        };
        expect(hashRequest(original as ChatCompletionRequest)).not.toBe(
          hashRequest(mutated as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("adding a new top-level key always changes the hash", () => {
    // Inject a key that is guaranteed not to collide with existing keys.
    fc.assert(
      fc.property(syntheticRequest, fc.string({ minLength: 1, maxLength: 16 }), (req, suffix) => {
        const original = req as Record<string, unknown>;
        const newKey = `__injected_${suffix}__`;
        // If the key already exists by some unlikely chance, skip.
        if (Object.prototype.hasOwnProperty.call(original, newKey)) return;
        const extended = { ...original, [newKey]: "sentinel" };
        expect(hashRequest(original as ChatCompletionRequest)).not.toBe(
          hashRequest(extended as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("removing a top-level key always changes the hash", () => {
    // Use a request that has at least 2 keys (model + messages always present)
    // and drop one of the non-messages keys when available, else drop model.
    fc.assert(
      fc.property(syntheticRequest, (req) => {
        const original = req as Record<string, unknown>;
        const keys = Object.keys(original);
        // Pick the last key to drop (never an empty object).
        const keyToDrop = keys[keys.length - 1];
        const reduced: Record<string, unknown> = { ...original };
        delete reduced[keyToDrop];
        // Only assert when the reduced object is non-empty.
        if (Object.keys(reduced).length === 0) return;
        expect(hashRequest(original as ChatCompletionRequest)).not.toBe(
          hashRequest(reduced as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("mutating a value nested inside an array element always changes the hash", () => {
    // Generate a request with exactly one tool whose function.name we then mutate.
    const withTool = fc
      .tuple(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 10 }),
      )
      .filter(([name, sfx]) => sfx.length > 0 && name !== name + sfx)
      .map(([name, sfx]) => ({
        model: "m",
        messages: [{ role: "user" as const, content: "hi" }],
        tools: [{ type: "function", function: { name, description: "desc" } }],
        _sfx: sfx,
      }));

    fc.assert(
      fc.property(withTool, ({ _sfx, ...req }) => {
        const mutated = {
          ...req,
          tools: [
            {
              ...req.tools[0],
              function: { ...req.tools[0].function, name: req.tools[0].function.name + _sfx },
            },
          ],
        };
        expect(hashRequest(req as unknown as ChatCompletionRequest)).not.toBe(
          hashRequest(mutated as unknown as ChatCompletionRequest),
        );
      }),
      { numRuns: 200 },
    );
  });
});
