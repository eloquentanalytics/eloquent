import { describe, it, expect } from "vitest";
import { BraveBackend } from "../../src/search/brave.js";
import { applySyntheticSearch } from "../../src/search/executor.js";
import { TtlLru } from "../../src/search/cache.js";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import {
  detectCapabilities,
  resolveFlags,
  resolveNeeded,
} from "../../src/capabilities.js";
import { sendRequest } from "../helpers/integration.js";
import { llama8bHuggingFace, llama3b } from "../fixtures/real-models.js";
import type { ChatCompletionRequest } from "../../src/types.js";

const BRAVE = !!process.env.BRAVE_API_KEY;
const LITELLM =
  !!process.env.LITELLM_MASTER_KEY && !!process.env.LITELLM_BASE_URL;
const enabled = BRAVE && LITELLM;

describe.skipIf(!enabled)("search end-to-end (real Brave + real LiteLLM)", () => {
  it("produces a completion that cites a Brave-sourced URL", async () => {
    const backend = new BraveBackend({ apiKey: process.env.BRAVE_API_KEY! });
    const cache = new TtlLru(10, 60_000);

    const profile = process.env.HUGGINGFACE_API_KEY
      ? llama8bHuggingFace
      : llama3b;

    const request: ChatCompletionRequest = {
      model: "placeholder",
      messages: [
        {
          role: "user",
          content:
            "What were the top news headlines today? Please reference at least one URL from the provided search results.",
        },
      ],
      web_search_options: { search_context_size: "medium" },
    };

    const requested = detectCapabilities(request);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);

    const { request: withSearch, flags } = await applySyntheticSearch(
      { ...request, model: profile.model_id },
      native,
      requested,
      { backend, cache }
    );

    const transformed = transformRequest(withSearch, native, flags);
    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    expect(response.choices.length).toBeGreaterThan(0);
    const content = response.choices[0].message.content;
    const text = typeof content === "string" ? content : content.map((p) => p.text).join("");
    // Pull the URLs injected from the Brave-derived prelude.
    const prelude =
      typeof withSearch.messages[withSearch.messages.length - 1].content === "string"
        ? (withSearch.messages[withSearch.messages.length - 1].content as string)
        : "";
    const urlMatches = [...prelude.matchAll(/url="([^"]+)"/g)].map((m) => m[1]);
    expect(urlMatches.length).toBeGreaterThan(0);
    const cited = urlMatches.some((u) => text.includes(domainOf(u)));
    expect(cited).toBe(true);
  });
});

function domainOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
