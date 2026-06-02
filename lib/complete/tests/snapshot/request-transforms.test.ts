import { describe, it, expect } from "vitest";
import {
  detectCapabilities,
  isCompatible,
  resolveFlags,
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
import type { ChatCompletionRequest } from "../../src/types.js";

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

// Pre-filter to compatible (fixture × profile) pairs (see request-shape.test.ts
// for the rationale). We never emit `.skip` markers — incompatible pairs are
// covered by the unit-level compatibility tests.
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

describe("snapshot — transformed request payloads (compatible fixture × profile)", () => {
  it.each(compatiblePairs)(
    "fixture %s × profile %s matches the locked snapshot",
    (name, _modelId, request, profile) => {
      const requested = detectCapabilities(request);
      const native = resolveFlags(profile.native);
      const transformed = transformRequest(
        { ...request, model: profile.model_id },
        native,
        requested
      );
      expect(transformed).toMatchSnapshot(`${name}__${profile.model_id}`);
    }
  );
});
