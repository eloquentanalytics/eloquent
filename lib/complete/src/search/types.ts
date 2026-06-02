/** A single search result as consumed by the injection layer. */
export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
  /** ISO date (YYYY-MM-DD) when Brave returned an age/published date; otherwise undefined. */
  published?: string;
}

/** Pluggable search backend. Implementations must not throw on HTTP errors
 *  unless they map them to the typed errors below. */
export interface SearchBackend {
  search(query: string, signal?: AbortSignal): Promise<SearchResult[]>;
}

/** Returns the UTC date as a YYYY-MM-DD string. */
export interface Clock {
  today(): string;
}

export class SearchAuthError extends Error {
  constructor(message = "Search backend authentication failed") {
    super(message);
    this.name = "SearchAuthError";
  }
}

export class SearchRateLimitError extends Error {
  constructor(message = "Search backend rate limit exceeded") {
    super(message);
    this.name = "SearchRateLimitError";
  }
}

export class SearchBackendError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "SearchBackendError";
    this.status = status;
  }
}
