import { vi } from "vitest";

export interface RecordedFetchCall {
  url: string;
  init?: RequestInit;
  timestamp: number;
}

export interface MockFetchHandle {
  /** All captured fetch calls in order. */
  calls: RecordedFetchCall[];
  /** Restore the original global fetch. */
  restore(): void;
  /** Replace the handler after installation. */
  setHandler(handler: FetchHandler): void;
}

export type FetchHandler = (
  url: string,
  init?: RequestInit
) => Response | Promise<Response>;

/**
 * Install a vi-stubbed `fetch` that delegates to the given handler and records
 * every call. Designed for unit-level search tests; LiteLLM tests may reuse it.
 */
export function installMockFetch(initial: FetchHandler): MockFetchHandle {
  let handler = initial;
  const calls: RecordedFetchCall[] = [];

  const stub = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as { url?: string } | undefined)?.url ?? String(input);
    calls.push({ url, init, timestamp: Date.now() });
    const signal = init?.signal;
    const handlerPromise = Promise.resolve(handler(url, init));
    if (!signal) return handlerPromise;
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => {
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      handlerPromise.then(
        (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  });

  vi.stubGlobal("fetch", stub);

  return {
    calls,
    restore: () => {
      vi.unstubAllGlobals();
    },
    setHandler: (next: FetchHandler) => {
      handler = next;
    },
  };
}

/**
 * Build a JSON `Response` mirroring the real `fetch` API.
 */
export function jsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string } = {}
): Response {
  const status = init.status ?? 200;
  return new Response(JSON.stringify(body), {
    status,
    statusText: init.statusText,
    headers: { "Content-Type": "application/json" },
  });
}
