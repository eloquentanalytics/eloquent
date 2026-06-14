import { describe, it, expect } from "vitest";
import { applySyntheticSearch } from "../../../src/search/executor.js";
import { TtlLru } from "../../../src/search/cache.js";
import type { SearchResult } from "../../../src/search/types.js";
import { scriptedBraveBackend } from "../../helpers/mock-brave.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatMessage,
} from "../../../src/types.js";

const FIXED_DATE = "2026-04-16";
const fixedClock = { today: () => FIXED_DATE };

function flags(
  search: boolean,
  reasoning = false,
  tools = false
): CapabilityFlags {
  return { search, reasoning, tools };
}

function sampleResults(): SearchResult[] {
  return [
    { url: "https://a.example.com/", title: "A", snippet: "alpha" },
    { url: "https://b.example.com/", title: "B", snippet: "beta" },
  ];
}

function sampleRequest(): ChatCompletionRequest {
  return {
    model: "m",
    messages: [
      { role: "user", content: "What is the weather in Paris?" },
    ],
    web_search_options: { search_context_size: "medium" },
  };
}

describe("applySyntheticSearch", () => {
  it("passes through untouched when search is not requested", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const req = sampleRequest();
    const { request, flags: out } = await applySyntheticSearch(
      req,
      flags(false),
      flags(false),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );
    expect(request).toBe(req);
    expect(out.search).toBe(false);
    expect(backend.callCount()).toBe(0);
  });

  it("passes through untouched when search is native", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const req = sampleRequest();
    const { request, flags: out } = await applySyntheticSearch(
      req,
      flags(true), // native has search
      flags(true), // requested has search
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );
    expect(request).toBe(req);
    expect(out.search).toBe(true);
    expect(backend.callCount()).toBe(0);
  });

  it("on success, injects <search_usage> system message and <search_results> prelude", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const req = sampleRequest();
    const { request, flags: out } = await applySyntheticSearch(
      req,
      flags(false),
      flags(true),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );

    expect(out.search).toBe(false);
    expect(backend.callCount()).toBe(1);

    // web_search fields gone
    expect(request.web_search_options).toBeUndefined();
    expect(request.tools?.some((t) => t.type === "web_search")).not.toBe(true);

    // New system message present
    const systemMsgs = request.messages.filter((m) => m.role === "system");
    expect(systemMsgs.length).toBe(1);
    const sysText = typeof systemMsgs[0].content === "string" ? systemMsgs[0].content : "";
    expect(sysText).toContain("<search_usage>");
    expect(sysText).toContain(FIXED_DATE);

    // User message prefixed
    const last = lastUser(request.messages);
    expect(last.startsWith("<search_results")).toBe(true);
    expect(last).toContain("What is the weather in Paris?");
  });

  it("on empty results, injects the empty-note system message and does not prepend <search_results>", async () => {
    const backend = scriptedBraveBackend({ fixed: [] });
    const req = sampleRequest();
    const { request, flags: out } = await applySyntheticSearch(
      req,
      flags(false),
      flags(true),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );
    expect(out.search).toBe(false);
    expect(backend.callCount()).toBe(1);

    const systemMsgs = request.messages.filter((m) => m.role === "system");
    expect(systemMsgs.length).toBe(1);
    const sysText = typeof systemMsgs[0].content === "string" ? systemMsgs[0].content : "";
    expect(sysText).toContain("Web search was attempted but returned no usable results");

    const last = lastUser(request.messages);
    expect(last.startsWith("<search_results")).toBe(false);
    expect(last).toBe("What is the weather in Paris?");
  });

  it("swallows backend errors and falls back", async () => {
    const backend = scriptedBraveBackend({ throws: new Error("boom") });
    const req = sampleRequest();
    const { request, flags: out } = await applySyntheticSearch(
      req,
      flags(false),
      flags(true),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );
    expect(out.search).toBe(false);
    const systemMsgs = request.messages.filter((m) => m.role === "system");
    expect(systemMsgs.length).toBe(1);
    const sysText = typeof systemMsgs[0].content === "string" ? systemMsgs[0].content : "";
    expect(sysText).toContain("Web search was attempted");
  });

  it("uses the cache for identical queries within TTL", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const cache = new TtlLru<SearchResult[]>(10, 60_000);
    const req = sampleRequest();

    for (let i = 0; i < 3; i++) {
      await applySyntheticSearch(req, flags(false), flags(true), {
        backend,
        clock: fixedClock,
        cache,
      });
    }
    expect(backend.callCount()).toBe(1);
  });

  it("preserves non-search tools and merges injections after existing system messages", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const req: ChatCompletionRequest = {
      model: "m",
      messages: [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "q" },
      ],
      tools: [
        { type: "web_search" },
        {
          type: "function",
          function: { name: "f", description: "d", parameters: {} },
        },
      ],
    };
    const { request } = await applySyntheticSearch(
      req,
      flags(false),
      flags(true),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );

    // function tool preserved, web_search stripped
    expect(request.tools?.length).toBe(1);
    expect(request.tools?.[0].type).toBe("function");

    // Order: first system (existing), then injected system, then user
    expect(request.messages[0].role).toBe("system");
    expect(
      typeof request.messages[0].content === "string" &&
        request.messages[0].content.includes("helpful assistant")
    ).toBe(true);
    expect(request.messages[1].role).toBe("system");
    expect(
      typeof request.messages[1].content === "string" &&
        request.messages[1].content.includes("<search_usage>")
    ).toBe(true);
  });

  it("handles empty-query edge case (no user msg) by taking fallback path without Brave call", async () => {
    const backend = scriptedBraveBackend({ fixed: sampleResults() });
    const req: ChatCompletionRequest = {
      model: "m",
      messages: [{ role: "system", content: "sys" }],
    };
    const { request } = await applySyntheticSearch(
      req,
      flags(false),
      flags(true),
      { backend, clock: fixedClock, cache: new TtlLru(10, 60_000) }
    );
    expect(backend.callCount()).toBe(0);
    const fallback = request.messages.find(
      (m) =>
        m.role === "system" &&
        typeof m.content === "string" &&
        m.content.includes("Web search was attempted")
    );
    expect(fallback).toBeDefined();
  });
});

function lastUser(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const c = messages[i].content;
      return typeof c === "string" ? c : c.map((p) => p.text).join("");
    }
  }
  throw new Error("no user");
}
