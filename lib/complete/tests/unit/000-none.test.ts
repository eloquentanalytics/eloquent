import { describe, it, expect } from "vitest";
import { detectCapabilities, resolveNeeded, resolveFlags, isCompatible, validateCompatibility, IncompatibleRequestError } from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { allVariants } from "../fixtures/requests/000-none.js";
import { allProfiles } from "../fixtures/model-profiles.js";
import { validateRequestFixture } from "../helpers/validators.js";


const variants = Object.entries(allVariants);

describe("000 — no capabilities", () => {
  describe.each(variants)("variant: %s", (_name, request) => {
    it("fixture is valid", () => {
      validateRequestFixture(request);
    });

    it("detects no capabilities", () => {
      const caps = detectCapabilities(request);
      expect(caps).toEqual({ search: false, reasoning: false, tools: false });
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

        it("resolves nothing needed", () => {
          const needed = resolveNeeded(requested, resolveFlags(profile.native));
          expect(needed).toEqual({ search: false, reasoning: false, tools: false });
        });

        it("transform is a pass-through", () => {
          const native = resolveFlags(profile.native);
          const transformed = transformRequest(request, native, requested);
          expect(transformed.model).toBe(request.model);
          expect(transformed.messages).toEqual(request.messages);
        });

        it("re-detect confirms no capabilities", () => {
          const native = resolveFlags(profile.native);
          const transformed = transformRequest(request, native, requested);
          const redetected = detectCapabilities(transformed);
          expect(redetected).toEqual({ search: false, reasoning: false, tools: false });
        });
      }
    });
  });
});
