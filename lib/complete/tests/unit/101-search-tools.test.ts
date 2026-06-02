import { describe, it, expect } from "vitest";
import { detectCapabilities, resolveNeeded, resolveFlags, isCompatible, validateCompatibility, IncompatibleRequestError } from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { allVariants } from "../fixtures/requests/101-search-tools.js";
import { allProfiles } from "../fixtures/model-profiles.js";
import { validateRequestFixture } from "../helpers/validators.js";


const variants = Object.entries(allVariants);

describe("101 — search + tools", () => {
  describe.each(variants)("variant: %s", (_name, request) => {
    it("fixture is valid", () => {
      validateRequestFixture(request);
    });

    it("detects search and tools, not reasoning", () => {
      const caps = detectCapabilities(request);
      expect(caps.search).toBe(true);
      expect(caps.reasoning).toBe(false);
      expect(caps.tools).toBe(true);
    });

    describe.each(allProfiles)("model: $model_id", (profile) => {
      const requested = detectCapabilities(request);
      const compatible = isCompatible(requested, profile);

      if (!compatible) {
        it("rejects incompatible request", () => {
          expect(() => validateCompatibility(requested, profile)).toThrow(IncompatibleRequestError);
        });
      } else {
        it("accepts compatible request", () => {
          expect(() => validateCompatibility(requested, profile)).not.toThrow();
        });

        // Synthetic-cap removal shape is asserted by
        // tests/contract/request-shape.test.ts across the full
        // (fixture × compatible-profile) matrix. The re-detect below is a
        // strictly stronger check on this suite's slice, so we drop the
        // redundant assertSyntheticCapsRemoved call.
        it("re-detect confirms synthetic caps removed, native preserved", () => {
          const native = resolveFlags(profile.native);
          const needed = resolveNeeded(requested, native);
          const transformed = transformRequest(request, native, requested);
          const redetected = detectCapabilities(transformed);

          if (needed.search) expect(redetected.search).toBe(false);
          else expect(redetected.search).toBe(true);

          if (needed.tools) expect(redetected.tools).toBe(false);
          else expect(redetected.tools).toBe(true);
        });
      }
    });
  });
});
