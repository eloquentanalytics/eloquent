import { describe, it, expect } from "vitest";
import {
  buildVariantsSearchParams,
  inferModelCountFromVariants,
  parseRegistryModelCount,
  parseRegistryVariantCount,
} from "../../../src/lib/litellm-registry-cache.js";

describe("parseRegistryVariantCount / parseRegistryModelCount", () => {
  it("prefers variant_count over count", () => {
    expect(parseRegistryVariantCount({ variant_count: 9, count: 1 }, 0)).toBe(9);
  });

  it("falls back to count then array length", () => {
    expect(parseRegistryVariantCount({ count: 100 }, 2)).toBe(100);
    expect(parseRegistryVariantCount({}, 5)).toBe(5);
  });

  it("reads model_count and models array length", () => {
    expect(parseRegistryModelCount({ model_count: 7000 })).toBe(7000);
    expect(parseRegistryModelCount({ models_count: 12 })).toBe(12);
    expect(parseRegistryModelCount({ models: [{}, {}] })).toBe(2);
    expect(parseRegistryModelCount({ count: 99 })).toBeNull();
  });
});

describe("inferModelCountFromVariants", () => {
  it("returns null when declared total does not match array length", () => {
    expect(inferModelCountFromVariants([{ canonical_id: "a" }], 99)).toBeNull();
  });

  it("counts distinct canonical_id when list is complete", () => {
    const v = [
      { canonical_id: "m1", model_id: "x" },
      { canonical_id: "m1", model_id: "x" },
      { canonical_id: "m2", model_id: "y" },
    ];
    expect(inferModelCountFromVariants(v, 3)).toBe(2);
  });

  it("falls back to model_id when canonical_id missing", () => {
    const v = [{ model_id: "openai/gpt-4" }, { model_id: "openai/gpt-4" }, { model_id: "anthropic/claude" }];
    expect(inferModelCountFromVariants(v, 3)).toBe(2);
  });

  it("returns null when no canonical_id or model_id on any row", () => {
    expect(inferModelCountFromVariants([{ id: "1" }, { id: "2" }], 2)).toBeNull();
  });
});

describe("buildVariantsSearchParams", () => {
  it("does not set limit unless provided", () => {
    const sp = buildVariantsSearchParams({});
    expect(sp.has("limit")).toBe(false);
  });

  it("forwards limit unchanged (no client cap)", () => {
    const sp = buildVariantsSearchParams({ limit: "99999" });
    expect(sp.get("limit")).toBe("99999");
  });

  it("forwards whitelisted filters", () => {
    const sp = buildVariantsSearchParams({
      org: "acme",
      country: "US",
      available_only: "true",
      limit: "100",
      foo: "bar",
    });
    expect(sp.get("org")).toBe("acme");
    expect(sp.get("country")).toBe("US");
    expect(sp.get("available_only")).toBe("true");
    expect(sp.get("limit")).toBe("100");
    expect(sp.get("foo")).toBeNull();
  });
});
