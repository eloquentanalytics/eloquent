import {
  SearchAuthError,
  SearchBackendError,
  SearchRateLimitError,
  type SearchBackend,
  type SearchResult,
} from "./types.js";

export interface BraveBackendOptions {
  apiKey: string;
  endpoint?: string;
  timeoutMs?: number;
  count?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_COUNT = 5;

/** Pluggable Brave Web Search backend. Maps HTTP failures to typed errors. */
export class BraveBackend implements SearchBackend {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly count: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: BraveBackendOptions) {
    if (!opts.apiKey) throw new Error("BraveBackend requires apiKey");
    this.apiKey = opts.apiKey;
    this.endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.count = opts.count ?? DEFAULT_COUNT;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    // Chain an external abort signal if provided.
    const externalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", externalAbort, { once: true });
    }

    const url = new URL(this.endpoint);
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(this.count));

    try {
      const res = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": this.apiKey,
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        throw new SearchAuthError(`Brave search auth failed (${res.status})`);
      }
      if (res.status === 429) {
        throw new SearchRateLimitError();
      }
      if (!res.ok) {
        throw new SearchBackendError(
          `Brave search HTTP ${res.status}`,
          res.status
        );
      }

      const body = (await res.json()) as unknown;
      return parseBraveBody(body);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", externalAbort);
    }
  }
}

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
  age?: string;
  page_age?: string;
}

interface BraveEnvelope {
  web?: { results?: BraveWebResult[] };
}

function parseBraveBody(body: unknown): SearchResult[] {
  if (!body || typeof body !== "object") return [];
  const envelope = body as BraveEnvelope;
  const raw = envelope.web?.results;
  if (!Array.isArray(raw)) return [];

  const out: SearchResult[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const url = typeof r.url === "string" ? r.url : undefined;
    const title = typeof r.title === "string" ? r.title : undefined;
    if (!url || !title) continue;
    const snippet = typeof r.description === "string" ? r.description : "";
    const published = normalizeDate(r.page_age ?? r.age);
    const result: SearchResult = { url, title, snippet };
    if (published) result.published = published;
    out.push(result);
  }
  return out;
}

/** Extract a YYYY-MM-DD date from Brave's `age`/`page_age` fields. */
function normalizeDate(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const isoMatch = raw.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const d = Date.parse(raw);
  if (!Number.isNaN(d)) {
    const date = new Date(d);
    const yyyy = date.getUTCFullYear().toString().padStart(4, "0");
    const mm = (date.getUTCMonth() + 1).toString().padStart(2, "0");
    const dd = date.getUTCDate().toString().padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  return undefined;
}
