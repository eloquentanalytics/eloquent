const ALLOWED_PARAMS = ["org", "country", "available_only", "limit"];

export function parseRegistryVariantCount(data: Record<string, unknown>, arrayLength: number): number {
  if (typeof data.variant_count === "number") return data.variant_count;
  if (typeof data.count === "number") return data.count;
  return arrayLength;
}

export function parseRegistryModelCount(data: Record<string, unknown>): number | null {
  if (typeof data.model_count === "number") return data.model_count;
  if (typeof data.models_count === "number") return data.models_count;
  if (Array.isArray(data.models)) return data.models.length;
  return null;
}

export function inferModelCountFromVariants(
  variants: Record<string, unknown>[],
  declaredTotal: number,
): number | null {
  if (variants.length !== declaredTotal) return null;

  const hasCanonicalId = variants.some((v) => typeof v.canonical_id === "string");
  const hasModelId = variants.some((v) => typeof v.model_id === "string");

  if (!hasCanonicalId && !hasModelId) return null;

  const field = hasCanonicalId ? "canonical_id" : "model_id";
  const distinct = new Set(variants.map((v) => v[field]));
  return distinct.size;
}

export function buildVariantsSearchParams(
  params: Record<string, string | undefined>,
): URLSearchParams {
  const sp = new URLSearchParams();
  for (const key of ALLOWED_PARAMS) {
    const val = params[key];
    if (val !== undefined) sp.set(key, val);
  }
  return sp;
}
