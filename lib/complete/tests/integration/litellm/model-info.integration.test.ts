import { describe, it, expect, beforeAll } from "vitest";
import { LiteLLMClient } from "../../../src/litellm/client.js";
import type { ModelInfo, LiteLLMModelEntry } from "../../../src/litellm/types.js";

const LITELLM_BASE_URL = process.env.LITELLM_BASE_URL;
const LITELLM_MASTER_KEY = process.env.LITELLM_MASTER_KEY;

describe.skipIf(!LITELLM_BASE_URL || !LITELLM_MASTER_KEY)(
  "LiteLLM Model Info Integration",
  () => {
    let client: LiteLLMClient;
    let allModels: LiteLLMModelEntry[];

    beforeAll(async () => {
      client = new LiteLLMClient({
        baseUrl: LITELLM_BASE_URL!,
        apiKey: LITELLM_MASTER_KEY!,
      });
      allModels = await client.fetchModels();
    });

    it("fetchModels returns a non-empty array", () => {
      expect(allModels.length).toBeGreaterThan(0);
      console.log(`Fetched ${allModels.length} models from LiteLLM`);
    });

    it("each entry has model_name, litellm_params, and model_info", () => {
      for (const entry of allModels.slice(0, 10)) {
        expect(entry).toHaveProperty("model_name");
        expect(typeof entry.model_name).toBe("string");
        expect(entry).toHaveProperty("litellm_params");
        expect(entry.litellm_params).toHaveProperty("model");
        expect(entry).toHaveProperty("model_info");
        expect(entry.model_info).toHaveProperty("id");
      }
    });

    it("model_info has typed identity fields", () => {
      for (const entry of allModels.slice(0, 10)) {
        const info = entry.model_info;
        expect(typeof info.id).toBe("string");
        // mode is optional but when present should be a string
        if (info.mode !== undefined && info.mode !== null) {
          expect(typeof info.mode).toBe("string");
        }
      }
    });

    it("retrieves gpt-4o with expected capabilities", async () => {
      const info = await client.getModelInfo("gpt-4o");
      if (!info) {
        console.warn("gpt-4o not found on this server, skipping");
        return;
      }

      expect(info.id).toBeDefined();
      expect(info.supports_function_calling).toBe(true);
      expect(info.max_input_tokens).toBeGreaterThan(0);
      expect(info.input_cost_per_token).toBeGreaterThan(0);
      expect(info.output_cost_per_token).toBeGreaterThan(0);
      console.log("gpt-4o:", {
        max_input_tokens: info.max_input_tokens,
        supports_function_calling: info.supports_function_calling,
        supports_reasoning: info.supports_reasoning,
        input_cost: info.input_cost_per_token,
        output_cost: info.output_cost_per_token,
      });
    });

    it("retrieves o4-mini with reasoning support", async () => {
      const info = await client.getModelInfo("o4-mini");
      if (!info) {
        console.warn("o4-mini not found on this server, skipping");
        return;
      }

      expect(info.supports_reasoning).toBe(true);
      expect(info.supports_function_calling).toBe(true);
      expect(info.max_input_tokens).toBeGreaterThan(0);
      console.log("o4-mini:", {
        max_input_tokens: info.max_input_tokens,
        supports_reasoning: info.supports_reasoning,
        supports_function_calling: info.supports_function_calling,
      });
    });

    it("retrieves gpt-4.1-nano with expected fields", async () => {
      const info = await client.getModelInfo("gpt-4.1-nano");
      if (!info) {
        console.warn("gpt-4.1-nano not found on this server, skipping");
        return;
      }

      expect(info.supports_function_calling).toBe(true);
      expect(info.max_input_tokens).toBeGreaterThan(0);
      expect(info.input_cost_per_token).toBeGreaterThan(0);
      console.log("gpt-4.1-nano:", {
        max_input_tokens: info.max_input_tokens,
        input_cost: info.input_cost_per_token,
        output_cost: info.output_cost_per_token,
      });
    });

    it("getModelInfoMap returns all models keyed by name", async () => {
      const map = await client.getModelInfoMap();
      // Map may be smaller than allModels if duplicate model_names exist (last wins)
      expect(map.size).toBeGreaterThan(0);
      expect(map.size).toBeLessThanOrEqual(allModels.length);

      // Spot-check a few known models
      for (const name of ["gpt-4o", "o4-mini", "gpt-4.1-nano"]) {
        if (map.has(name)) {
          const info = map.get(name)!;
          expect(typeof info.id).toBe("string");
          expect(info.max_input_tokens).toBeGreaterThan(0);
        }
      }
    });

    it("returns null for non-existent model", async () => {
      const info = await client.getModelInfo(
        "definitely-not-a-real-model-xyz",
      );
      expect(info).toBeNull();
    });

    it("capability booleans are boolean or null", () => {
      const capFields = [
        "supports_function_calling",
        "supports_reasoning",
        "supports_web_search",
        "supports_vision",
      ] as const;

      for (const entry of allModels.slice(0, 20)) {
        for (const field of capFields) {
          const val = entry.model_info[field];
          expect(
            val === true || val === false || val === null || val === undefined,
          ).toBe(true);
        }
      }
    });

    it("numeric fields are numbers or null when present", () => {
      const numFields = [
        "max_input_tokens",
        "max_output_tokens",
        "input_cost_per_token",
        "output_cost_per_token",
      ] as const;

      for (const entry of allModels.slice(0, 20)) {
        for (const field of numFields) {
          const val = entry.model_info[field];
          if (val !== null && val !== undefined) {
            expect(typeof val).toBe("number");
          }
        }
      }
    });

    describe("fetchDetailedModels filtering", () => {
      it("excludes wildcards by default", async () => {
        const detailed = await client.fetchDetailedModels();
        expect(detailed.length).toBeLessThan(allModels.length);
        expect(detailed.every((m) => !m.model_name.includes("/*"))).toBe(
          true,
        );
        console.log(
          `Detailed (no wildcards): ${detailed.length} of ${allModels.length}`,
        );
      });

      it("requireMetadata filters to models with populated fields", async () => {
        const detailed = await client.fetchDetailedModels({
          requireMetadata: true,
        });
        expect(detailed.length).toBeGreaterThan(0);
        expect(detailed.length).toBeLessThan(allModels.length);
        // Every remaining model should have at least one key field
        for (const entry of detailed) {
          const mi = entry.model_info;
          const hasAny =
            mi.supports_function_calling != null ||
            mi.supports_reasoning != null ||
            mi.supports_web_search != null ||
            mi.max_input_tokens != null ||
            mi.input_cost_per_token != null;
          expect(hasAny).toBe(true);
        }
        console.log(
          `With metadata: ${detailed.length} of ${allModels.length}`,
        );
      });

      it("getModelInfoMap with requireMetadata has no empty entries", async () => {
        const map = await client.getModelInfoMap({ requireMetadata: true });
        expect(map.size).toBeGreaterThan(0);
        expect(map.has("gpt-4o")).toBe(true);
        // No wildcards
        for (const key of map.keys()) {
          expect(key).not.toContain("/*");
        }
      });

      it("managedOnly returns only eloquent_registry models", async () => {
        const managed = await client.fetchDetailedModels({
          managedOnly: true,
        });
        expect(managed.length).toBeGreaterThan(0);
        console.log(
          `Managed models: ${managed.length} of ${allModels.length}`,
        );

        // Every model should have managed_by and registry fields
        for (const entry of managed) {
          const mi = entry.model_info;
          expect(mi.managed_by).toBe("eloquent_registry");
          expect(mi.model_alias_id).toBeDefined();
          expect(mi.snapshot_model_id).toBeDefined();
          expect(mi.publisher_id).toBeDefined();
          expect(mi.model_family_id).toBeDefined();
          expect(mi.capability_profile_id).toBeDefined();
          expect(mi.schema_setting_name).toBe("model_info_schema");
        }

        // Print summary
        for (const entry of managed) {
          const mi = entry.model_info;
          console.log(
            `  ${mi.model_alias_id} → ${mi.snapshot_model_id} (${mi.capability_profile_id})`,
          );
        }
      });

      it("managed models have onboarded_at timestamps", async () => {
        const managed = await client.fetchDetailedModels({
          managedOnly: true,
        });
        for (const entry of managed) {
          expect(entry.model_info.onboarded_at).toBeDefined();
          expect(typeof entry.model_info.onboarded_at).toBe("string");
        }
      });

      it("getModelInfoMap with managedOnly", async () => {
        const map = await client.getModelInfoMap({ managedOnly: true });
        expect(map.size).toBeGreaterThan(0);
        for (const [name, info] of map) {
          expect(info.managed_by).toBe("eloquent_registry");
          expect(name).toContain("::");
        }
      });
    });
  },
);
