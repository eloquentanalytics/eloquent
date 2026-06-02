import { describe, it, expect } from "vitest";
import { detectCapabilities, resolveNeeded, resolveFlags, isCompatible, validateCompatibility, IncompatibleRequestError } from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import { allVariants } from "../fixtures/requests/011-search-reasoning.js";
import { realModels } from "../fixtures/real-models.js";
import { validateRequestFixture, validateResponse } from "../helpers/validators.js";
import { sendRequest } from "../helpers/integration.js";
const variants = Object.entries(allVariants);

describe("011 — search + reasoning (integration)", () => {
  describe.each(variants)("variant: %s", (_name, request) => {
    describe.each(realModels)("model: $model_id", (profile) => {
      const requested = detectCapabilities(request);
      const compatible = isCompatible(requested, profile);

      if (!compatible) {
        it("rejects incompatible request", () => {
          expect(() => validateCompatibility(requested, profile)).toThrow(IncompatibleRequestError);
        });
      } else {
        it("full pipeline: detect → validate → resolve → transform → send → transform response", async () => {
          validateRequestFixture(request);
          validateCompatibility(requested, profile);

          const native = resolveFlags(profile.native);
          const needed = resolveNeeded(requested, native);
          const transformed = transformRequest({ ...request, model: profile.model_id }, native, requested);

          const rawResponse = await sendRequest(transformed);
          const response = transformResponse(rawResponse, needed);

          validateResponse(response);
          expect(response.choices.length).toBeGreaterThan(0);
        });
      }
    });
  });
});
