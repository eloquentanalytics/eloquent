import { describe, it, expect } from "vitest";
import { toModelProfile, buildProfiles } from "../../../src/litellm/profiles.js";
import type { LiteLLMModelEntry } from "../../../src/litellm/types.js";

function makeEntry(
  overrides: Partial<LiteLLMModelEntry> & { model_name: string },
): LiteLLMModelEntry {
  return {
    model_name: overrides.model_name,
    litellm_params: overrides.litellm_params ?? { model: overrides.model_name },
    model_info: {
      id: "test-id",
      managed_by: "eloquent_registry",
      ...overrides.model_info,
    },
  };
}

describe("toModelProfile", () => {
  it("maps a reasoning model with supports_reasoning: true", () => {
    const entry = makeEntry({
      model_name: "o4-mini",
      model_info: {
        id: "id-1",
        supports_reasoning: true,
        supports_function_calling: true,
        publisher_id: "openai",
        model_family_id: "o4-mini",
      },
    });

    const profile = toModelProfile(entry);

    expect(profile.model_id).toBe("o4-mini");
    expect(profile.provider_id).toBe("openai");
    expect(profile.native.reasoning).toBe(true);
    expect(profile.native.tools).toBe(true);
    expect(profile.required?.reasoning).toBe(true);
  });

  it("maps a tools-only model with supports_function_calling: true", () => {
    const entry = makeEntry({
      model_name: "gpt-4.1-nano",
      model_info: {
        id: "id-2",
        supports_function_calling: true,
        supports_reasoning: false,
        publisher_id: "openai",
      },
    });

    const profile = toModelProfile(entry);

    expect(profile.native.tools).toBe(true);
    expect(profile.native.reasoning).toBeUndefined();
    expect(profile.required).toBeUndefined();
  });

  it("treats null/missing capability fields as false (omitted from native)", () => {
    const entry = makeEntry({
      model_name: "basic-model",
      model_info: {
        id: "id-3",
        supports_function_calling: null,
        supports_reasoning: undefined,
        supports_web_search: null,
        litellm_provider: "custom",
      },
    });

    const profile = toModelProfile(entry);

    expect(profile.native).toEqual({});
    expect(profile.provider_id).toBe("custom");
  });

  it("maps web search capability", () => {
    const entry = makeEntry({
      model_name: "perplexity/sonar-pro",
      model_info: {
        id: "id-4",
        supports_web_search: true,
        publisher_id: "perplexity",
      },
    });

    const profile = toModelProfile(entry);

    expect(profile.native.search).toBe(true);
  });

  it("falls back to 'unknown' provider when no publisher or litellm_provider", () => {
    const entry = makeEntry({
      model_name: "mystery-model",
      model_info: { id: "id-5" },
    });

    const profile = toModelProfile(entry);

    expect(profile.provider_id).toBe("unknown");
  });
});

describe("buildProfiles", () => {
  it("filters to managed-only entries", () => {
    const entries: LiteLLMModelEntry[] = [
      makeEntry({
        model_name: "managed-model",
        model_info: { id: "1", managed_by: "eloquent_registry", publisher_id: "openai" },
      }),
      makeEntry({
        model_name: "unmanaged-model",
        model_info: { id: "2", managed_by: undefined, publisher_id: "openai" },
      }),
      makeEntry({
        model_name: "other-managed",
        model_info: { id: "3", managed_by: "something_else", publisher_id: "openai" },
      }),
    ];

    const profiles = buildProfiles(entries);

    expect(profiles).toHaveLength(1);
    expect(profiles[0].model_id).toBe("managed-model");
  });

  it("maps model_name as model_id", () => {
    const entries: LiteLLMModelEntry[] = [
      makeEntry({
        model_name: "gpt-4.1",
        model_info: { id: "id-x", managed_by: "eloquent_registry", publisher_id: "openai" },
      }),
    ];

    const profiles = buildProfiles(entries);

    expect(profiles[0].model_id).toBe("gpt-4.1");
  });
});
