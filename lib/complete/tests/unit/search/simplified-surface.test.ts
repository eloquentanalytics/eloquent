import { describe, it, expect } from "vitest";
import { applySyntheticSearch } from "../../../src/search/executor.js";
import { TtlLru } from "../../../src/search/cache.js";
import { transformRequest } from "../../../src/transform/request.js";
import { transformResponse } from "../../../src/transform/response.js";
import { scriptedBraveBackend } from "../../helpers/mock-brave.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../../src/types.js";

const FIXED = { today: () => "2026-04-16" };
const req = (
  overrides: Partial<ChatCompletionRequest> = {}
): ChatCompletionRequest => ({
  model: "m",
  messages: [{ role: "user", content: "What is quantum entanglement?" }],
  ...overrides,
});

const flags = (
  search: boolean,
  reasoning = false,
  tools = false
): CapabilityFlags => ({ search, reasoning, tools });

describe("simplified surface contract (search)", () => {
  it("no web_search_options on outgoing request after synthetic search", async () => {
    const backend = scriptedBraveBackend({
      fixed: [{ url: "https://x", title: "x", snippet: "x" }],
    });
    const r = req({ web_search_options: { search_context_size: "high" } });
    const { request } = await applySyntheticSearch(
      r,
      flags(false),
      flags(true),
      { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
    );
    expect(request.web_search_options).toBeUndefined();
  });

  it("no web_search-typed tool on outgoing request after synthetic search", async () => {
    const backend = scriptedBraveBackend({
      fixed: [{ url: "https://x", title: "x", snippet: "x" }],
    });
    const r = req({ tools: [{ type: "web_search" }] });
    const { request } = await applySyntheticSearch(
      r,
      flags(false),
      flags(true),
      { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
    );
    expect(request.tools?.some((t) => t.type === "web_search")).not.toBe(true);
  });

  it("after applySyntheticSearch, transformRequest does not re-inject", async () => {
    const backend = scriptedBraveBackend({
      fixed: [{ url: "https://x", title: "x", snippet: "x" }],
    });
    const r = req({ web_search_options: { search_context_size: "high" } });
    const result = await applySyntheticSearch(r, flags(false), flags(true), {
      backend,
      clock: FIXED,
      cache: new TtlLru(10, 60_000),
    });
    const transformed = transformRequest(result.request, flags(false), result.flags);
    // Should be pass-through (search flag cleared; no other caps)
    expect(transformed).toBe(result.request);
  });

  it("response transform strips stray <search_query> when synthetic.search", () => {
    const resp: ChatCompletionResponse = {
      id: "1",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "Here is the answer. <search_query>echoed query</search_query> Still more text.",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, flags(true));
    const content = out.choices[0].message.content as string;
    expect(content).not.toContain("<search_query>");
    expect(content).toContain("Here is the answer");
    expect(content).toContain("Still more text");
  });

  it("response transform is pass-through when synthetic flags are all false", () => {
    const resp: ChatCompletionResponse = {
      id: "1",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "hi" },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, flags(false));
    expect(out).toBe(resp);
  });
});
