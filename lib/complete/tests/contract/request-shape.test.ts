import { describe, it, expect } from "vitest";
import {
  detectCapabilities,
  isCompatible,
  resolveFlags,
  resolveNeeded,
} from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { allVariants as v000 } from "../fixtures/requests/000-none.js";
import { allVariants as v001 } from "../fixtures/requests/001-search.js";
import { allVariants as v010 } from "../fixtures/requests/010-reasoning.js";
import { allVariants as v011 } from "../fixtures/requests/011-search-reasoning.js";
import { allVariants as v100 } from "../fixtures/requests/100-tools.js";
import { allVariants as v101 } from "../fixtures/requests/101-search-tools.js";
import { allVariants as v110 } from "../fixtures/requests/110-reasoning-tools.js";
import { allVariants as v111 } from "../fixtures/requests/111-all.js";
import { allProfiles } from "../fixtures/model-profiles.js";
import { assertSyntheticCapsRemoved } from "../helpers/validators.js";
import type {
  ChatCompletionRequest,
  ModelProfile,
} from "../../src/types.js";

/**
 * Tiny helper that mirrors what the integration tests do today: rewrite the
 * outgoing request's `model` to the profile's `model_id`. Once the
 * orchestrator (G2) lands this becomes part of the dispatch step.
 */
function applyModelRewrite(
  req: ChatCompletionRequest,
  profile: ModelProfile
): ChatCompletionRequest {
  return { ...req, model: profile.model_id };
}

const allFixtures: [string, ChatCompletionRequest][] = [
  ...Object.entries(v000),
  ...Object.entries(v001),
  ...Object.entries(v010),
  ...Object.entries(v011),
  ...Object.entries(v100),
  ...Object.entries(v101),
  ...Object.entries(v110),
  ...Object.entries(v111),
];

// Pre-filter to compatible (fixture × profile) pairs. Incompatible pairs are
// already covered by `tests/unit/{000…111}.test.ts` (which assert that
// `validateCompatibility` throws for the same matrix), so emitting `it.skip`
// markers here would just be noise in the reporter.
const compatiblePairs = allFixtures.flatMap(([name, request]) => {
  const requested = detectCapabilities(request);
  return allProfiles
    .filter((profile) => isCompatible(requested, profile))
    .map(
      (profile) =>
        [name, profile.model_id, request, profile] as [
          string,
          string,
          ChatCompletionRequest,
          (typeof allProfiles)[number],
        ]
    );
});

describe("contract — outgoing request shape (compatible fixture × profile)", () => {
  describe.each(compatiblePairs)(
    "fixture: %s × profile: %s",
    (_name, _modelId, request, profile) => {
      const requested = detectCapabilities(request);
      const native = resolveFlags(profile.native);
      const needed = resolveNeeded(requested, native);

      const baseline = applyModelRewrite(request, profile);
      const transformed = transformRequest(baseline, native, requested);

      it("model is rewritten to profile.model_id", () => {
        expect(transformed.model).toBe(profile.model_id);
      });

      it("synthetic capability fields are removed", () => {
        assertSyntheticCapsRemoved(transformed, needed);
      });

      it("tool_choice is never forwarded (G11)", () => {
        expect(transformed.tool_choice).toBeUndefined();
      });

      if (!needed.tools && requested.tools) {
        it("native function tools are forwarded unmodified", () => {
          const original = (request.tools ?? []).filter(
            (t) => t.type === "function"
          );
          const out = (transformed.tools ?? []).filter(
            (t) => t.type === "function"
          );
          expect(out).toEqual(original);
        });
      }

      if (!needed.search && requested.search && native.search) {
        it("native web_search-style fields are preserved", () => {
          if (request.web_search_options) {
            expect(transformed.web_search_options).toEqual(
              request.web_search_options
            );
          }
          if (request.tools?.some((t) => t.type === "web_search")) {
            const out = transformed.tools?.filter(
              (t) => t.type === "web_search"
            );
            expect(out?.length).toBeGreaterThan(0);
          }
        });
      }

      if (!needed.reasoning && requested.reasoning && native.reasoning) {
        it("native reasoning_effort is preserved", () => {
          expect(transformed.reasoning_effort).toBe(request.reasoning_effort);
        });
      }

      it("passthrough keys (temperature, metadata) survive identically", () => {
        const augmented: ChatCompletionRequest = {
          ...baseline,
          temperature: 0.42,
          metadata: { trace_id: "abc-123" },
        };
        const out = transformRequest(augmented, native, requested);
        expect(out.temperature).toBe(0.42);
        expect(out.metadata).toEqual({ trace_id: "abc-123" });
      });
    }
  );
});
