import { describe, it, expect } from "vitest";
import { detectCapabilities, resolveNeeded, resolveFlags, isCompatible, validateCompatibility, IncompatibleRequestError } from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { allVariants } from "../fixtures/requests/110-reasoning-tools.js";
import { allProfiles } from "../fixtures/model-profiles.js";
import { validateRequestFixture } from "../helpers/validators.js";


const variants = Object.entries(allVariants);

describe("110 — reasoning + tools", () => {
  describe.each(variants)("variant: %s", (_name, request) => {
    it("fixture is valid", () => {
      validateRequestFixture(request);
    });

    it("detects reasoning and tools, not search", () => {
      const caps = detectCapabilities(request);
      expect(caps.search).toBe(false);
      expect(caps.reasoning).toBe(true);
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

          if (needed.reasoning) expect(redetected.reasoning).toBe(false);
          else expect(redetected.reasoning).toBe(true);

          if (needed.tools) expect(redetected.tools).toBe(false);
          else expect(redetected.tools).toBe(true);
        });
      }
    });
  });
});
