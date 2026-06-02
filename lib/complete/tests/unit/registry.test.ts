import { describe, it, expect } from "vitest";
import { ModelRegistry } from "../../src/registry.js";
import type { ModelProfile } from "../../src/types.js";

const profileA: ModelProfile = {
  model_id: "model-a",
  provider_id: "provider-a",
  native: { tools: true },
};

const profileB: ModelProfile = {
  model_id: "model-b",
  provider_id: "provider-b",
  native: { reasoning: true },
};

describe("ModelRegistry", () => {
  it("resolves a known model", () => {
    const reg = new ModelRegistry([profileA, profileB]);
    expect(reg.resolve("model-a")).toBe(profileA);
    expect(reg.resolve("model-b")).toBe(profileB);
  });

  it("returns undefined for unknown model", () => {
    const reg = new ModelRegistry([profileA]);
    expect(reg.resolve("no-such-model")).toBeUndefined();
  });

  it("last profile wins on duplicate model_id", () => {
    const duplicate: ModelProfile = {
      model_id: "model-a",
      provider_id: "provider-override",
      native: { search: true },
    };
    const reg = new ModelRegistry([profileA, duplicate]);
    expect(reg.resolve("model-a")).toBe(duplicate);
  });

  it("works with empty profiles list", () => {
    const reg = new ModelRegistry([]);
    expect(reg.resolve("anything")).toBeUndefined();
  });
});
