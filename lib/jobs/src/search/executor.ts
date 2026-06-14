import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatMessage,
  MessageContentTextPart,
} from "../types.js";
import { TtlLru } from "./cache.js";
import {
  formatEmptyNote,
  formatSearchResultsPrelude,
  formatSearchUsage,
} from "./format.js";
import { deriveQuery } from "./query.js";
import type { Clock, SearchBackend, SearchResult } from "./types.js";

export interface SyntheticSearchDeps {
  backend: SearchBackend;
  clock?: Clock;
  cache?: TtlLru<SearchResult[]>;
}

export interface SyntheticSearchOutput {
  request: ChatCompletionRequest;
  flags: CapabilityFlags;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CACHE_MAX = 100;

function utcTodayISO(): string {
  const d = new Date();
  const yyyy = d.getUTCFullYear().toString().padStart(4, "0");
  const mm = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const dd = d.getUTCDate().toString().padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

const defaultClock: Clock = { today: utcTodayISO };
const defaultCache = new TtlLru<SearchResult[]>(
  DEFAULT_CACHE_MAX,
  DEFAULT_CACHE_TTL_MS
);

/**
 * If `requested.search && !native.search`, perform one web search and inject
 * the results into `request`. Otherwise pass through unchanged.
 *
 * Returns the (possibly modified) request plus an updated flags object with
 * `search` cleared so a downstream pass does not double-inject.
 *
 * In the job board, this runs at the sync-facade / job-post boundary
 * (`handleChatCompletion`, before `postJob`): search is executed once, the
 * results are folded into the messages the bound worker will claim, and the
 * native-search fields (`web_search_options`, `web_search`-typed tools) are
 * stripped so the worker never re-runs search on the same turn. There are no
 * model profiles in the job board, so the wiring site supplies
 * `native.search = false` (the worker is opaque to this service).
 *
 * Never throws for backend errors — they degrade to the empty-note fallback.
 */
export async function applySyntheticSearch(
  request: ChatCompletionRequest,
  native: CapabilityFlags,
  requested: CapabilityFlags,
  deps: SyntheticSearchDeps
): Promise<SyntheticSearchOutput> {
  const synthetic = requested.search && !native.search;
  if (!synthetic) {
    return { request, flags: requested };
  }

  const clock = deps.clock ?? defaultClock;
  const cache = deps.cache ?? defaultCache;

  const query = deriveQuery(request);
  let results: SearchResult[] = [];
  if (query) {
    results = await fetchWithCache(query, cache, deps.backend);
  }

  const stripped = stripSearchFields(request);
  const injected =
    results.length > 0
      ? injectSuccess(stripped, query, results, clock.today())
      : injectFallback(stripped);

  return {
    request: injected,
    flags: { ...requested, search: false },
  };
}

async function fetchWithCache(
  query: string,
  cache: TtlLru<SearchResult[]>,
  backend: SearchBackend
): Promise<SearchResult[]> {
  const cached = cache.get(query);
  if (cached) return cached;
  try {
    const results = await backend.search(query);
    cache.set(query, results);
    return results;
  } catch {
    // Swallow: caller falls back to empty-note path.
    return [];
  }
}

/** Remove all native-search request fields so the bound worker never re-runs
 *  search on the same turn. */
function stripSearchFields(
  request: ChatCompletionRequest
): ChatCompletionRequest {
  const out: ChatCompletionRequest = { ...request };
  if (out.tools) {
    const filtered = out.tools.filter((t) => t.type !== "web_search");
    if (filtered.length === 0) delete out.tools;
    else out.tools = filtered;
  }
  delete out.web_search_options;
  return out;
}

function injectSuccess(
  request: ChatCompletionRequest,
  query: string,
  results: SearchResult[],
  today: string
): ChatCompletionRequest {
  const usage = formatSearchUsage(query, today);
  const prelude = formatSearchResultsPrelude(query, results);
  const withSystem = appendSystemMessage(request.messages, usage);
  const withPrelude = prependToLastUserMessage(withSystem, prelude);
  return { ...request, messages: withPrelude };
}

function injectFallback(
  request: ChatCompletionRequest
): ChatCompletionRequest {
  const withSystem = appendSystemMessage(request.messages, formatEmptyNote());
  return { ...request, messages: withSystem };
}

/**
 * Insert a new system message right after the last existing system message,
 * or at the start if no system messages exist.
 */
function appendSystemMessage(
  messages: ChatMessage[],
  content: string
): ChatMessage[] {
  const msgs = [...messages];
  let insertAt = 0;
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role === "system") insertAt = i + 1;
    else break;
  }
  const newMsg: ChatMessage = { role: "system", content };
  msgs.splice(insertAt, 0, newMsg);
  return msgs;
}

function prependToLastUserMessage(
  messages: ChatMessage[],
  prelude: string
): ChatMessage[] {
  const msgs = [...messages];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role !== "user") continue;
    const existing = msgs[i];
    if (typeof existing.content === "string") {
      msgs[i] = { ...existing, content: prelude + existing.content };
    } else {
      const newParts: MessageContentTextPart[] = [
        { type: "text", text: prelude },
        ...existing.content,
      ];
      msgs[i] = { ...existing, content: newParts };
    }
    break;
  }
  return msgs;
}
