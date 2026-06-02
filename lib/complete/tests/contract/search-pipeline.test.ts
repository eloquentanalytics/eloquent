import { describe, it, expect } from "vitest";
import {
  detectCapabilities,
  resolveFlags,
  resolveNeeded,
  isCompatible,
} from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { applySyntheticSearch } from "../../src/search/executor.js";
import { TtlLru } from "../../src/search/cache.js";
import { scriptedBraveBackend } from "../helpers/mock-brave.js";
import { assertSyntheticCapsRemoved } from "../helpers/validators.js";
import { allVariants as searchVariants } from "../fixtures/requests/001-search.js";
import { allVariants as searchReasoningVariants } from "../fixtures/requests/011-search-reasoning.js";
import { allVariants as searchToolsVariants } from "../fixtures/requests/101-search-tools.js";
import { allVariants as allCapsVariants } from "../fixtures/requests/111-all.js";
import { realModels } from "../fixtures/real-models.js";
import type { SearchResult } from "../../src/search/types.js";
import type { CapabilityFlags, ChatCompletionRequest } from "../../src/types.js";

const FIXED = { today: () => "2026-04-16" };

const FIVE_RESULTS: SearchResult[] = [
  {
    url: "https://result1.example.com/",
    title: "Result One",
    snippet: "First result body.",
    published: "2026-04-10",
  },
  {
    url: "https://result2.example.com/",
    title: "Result Two",
    snippet: "Second result body.",
  },
  {
    url: "https://result3.example.com/",
    title: "Result Three",
    snippet: "Third result body.",
    published: "2026-04-11",
  },
  {
    url: "https://result4.example.com/",
    title: "Result Four",
    snippet: "Fourth result body.",
  },
  {
    url: "https://result5.example.com/",
    title: "Result Five",
    snippet: "Fifth result body.",
    published: "2026-04-12",
  },
];

const allSearchFixtures: [string, ChatCompletionRequest][] = [
  ...Object.entries(searchVariants),
  ...Object.entries(searchReasoningVariants),
  ...Object.entries(searchToolsVariants),
  ...Object.entries(allCapsVariants),
];

// Pre-filter to compatible (fixture × profile) pairs so we never emit
// `it.skip("incompatible …")` markers. Incompatibility is already proven by
// `tests/unit/{000…111}.test.ts` (which assert `validateCompatibility` throws
// for the same matrix); re-skipping here is noise.
const compatiblePipelinePairs = allSearchFixtures.flatMap(
  ([name, request]) => {
    const requested = detectCapabilities(request);
    return realModels
      .filter((profile) => isCompatible(requested, profile))
      .map((profile) => [name, request, profile] as const);
  }
);

describe("search pipeline contract", () => {
  describe.each(
    compatiblePipelinePairs.map(([name, request, profile]) => [
      name,
      profile.model_id,
      request,
      profile,
    ])
  )("fixture: %s × model: %s", (_name, _modelId, request, profile) => {
      const requested = detectCapabilities(request);
      const native = resolveFlags(profile.native);

      const needed = resolveNeeded(requested, native);

      if (!needed.search) {
        it("does not call Brave when search is native or not requested", async () => {
          const backend = scriptedBraveBackend({ fixed: FIVE_RESULTS });
          await applySyntheticSearch(
            { ...request, model: profile.model_id },
            native,
            requested,
            { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
          );
          expect(backend.callCount()).toBe(0);
        });
        return;
      }

      it("success path: injects <search_usage> + <search_results> and clears flags", async () => {
        const backend = scriptedBraveBackend({ fixed: FIVE_RESULTS });
        const result = await applySyntheticSearch(
          { ...request, model: profile.model_id },
          native,
          requested,
          { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
        );

        expect(result.flags.search).toBe(false);
        expect(backend.callCount()).toBe(1);

        const transformed = transformRequest(result.request, native, result.flags);

        // Contract assertions B1–B4
        assertSyntheticCapsRemoved(
          transformed,
          { ...needed, search: true } satisfies CapabilityFlags,
          { searchMode: "injected" }
        );
        expect(transformed.web_search_options).toBeUndefined();
        expect(transformed.tools?.some((t) => t.type === "web_search")).not.toBe(true);
        expect(transformed.model).toBe(profile.model_id);
      });

      it("fallback path (empty results): inject empty-note system line, no <search_results>", async () => {
        const backend = scriptedBraveBackend({ fixed: [] });
        const result = await applySyntheticSearch(
          { ...request, model: profile.model_id },
          native,
          requested,
          { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
        );
        const transformed = transformRequest(result.request, native, result.flags);
        assertSyntheticCapsRemoved(
          transformed,
          { ...needed, search: true } satisfies CapabilityFlags,
          { searchMode: "fallback" }
        );
      });

      it("fallback path (backend throws): does not surface the error to caller", async () => {
        const backend = scriptedBraveBackend({ throws: new Error("network") });
        const result = await applySyntheticSearch(
          { ...request, model: profile.model_id },
          native,
          requested,
          { backend, clock: FIXED, cache: new TtlLru(10, 60_000) }
        );
        const transformed = transformRequest(result.request, native, result.flags);
        assertSyntheticCapsRemoved(
          transformed,
          { ...needed, search: true } satisfies CapabilityFlags,
          { searchMode: "fallback" }
        );
      });
    }
  );
});
