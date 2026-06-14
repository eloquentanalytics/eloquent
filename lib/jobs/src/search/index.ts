import type { CapabilityFlags, ChatCompletionRequest } from "../types.js";

export * from "./types.js";
export { deriveQuery } from "./query.js";
export {
  formatSearchUsage,
  formatSearchResultsPrelude,
  formatEmptyNote,
  xmlEscape,
} from "./format.js";
export { TtlLru } from "./cache.js";
export { BraveBackend, type BraveBackendOptions } from "./brave.js";
export {
  applySyntheticSearch,
  type SyntheticSearchDeps,
  type SyntheticSearchOutput,
} from "./executor.js";

/**
 * §5.1 detection rule for the search axis: the caller requested search iff the
 * request carries `web_search_options` OR any `tools[i].type === "web_search"`.
 * Any `search_context_size` is ignored (§1a binary switch).
 *
 * The job board has no model profiles, so `native.search` is always false at
 * the wiring site; `requestedSearchFlags` builds the `requested` flag object
 * that `applySyntheticSearch` consumes. Only the `search` axis is meaningful
 * to the executor — `reasoning`/`tools` are carried as `false` for shape.
 */
export function requestedSearchFlags(
  request: ChatCompletionRequest
): CapabilityFlags {
  const hasOptions = request.web_search_options != null;
  const hasTool =
    Array.isArray(request.tools) &&
    request.tools.some((t) => t.type === "web_search");
  return { search: hasOptions || hasTool, reasoning: false, tools: false };
}

/** The job board cannot detect provider-native search (workers are opaque),
 *  so the native flag set is always all-false at the wiring site. */
export const NO_NATIVE_CAPS: CapabilityFlags = {
  search: false,
  reasoning: false,
  tools: false,
};
