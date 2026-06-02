import { installMockFetch, jsonResponse, type MockFetchHandle } from "../../helpers/mock-fetch.js";

/**
 * Thin wrapper over `installMockFetch` (which itself uses `vi.stubGlobal`)
 * that scripts a single canned reply for the next LiteLLM-bound POST.
 *
 * We intentionally avoid `undici` MockAgent here: the service's transport is
 * the bundled global `fetch`, which is the same primitive `installMockFetch`
 * already intercepts in the existing search tests. Swapping in MockAgent
 * would require an additional `setGlobalDispatcher` plumbing layer for no
 * test-side gain.
 */
export interface MockLitellmOptions {
  /** Match URLs containing this substring. Defaults to "/chat/completions". */
  urlMatch?: string;
  /** Status code (default 200). */
  status?: number;
  /** Response body — JSON-stringified for the wire. */
  response: unknown;
}

export interface MockLitellmHandle extends MockFetchHandle {
  /** All recorded POST bodies as parsed JSON, in call order. */
  parsedBodies(): unknown[];
  /** Number of intercepted matching calls. */
  callCount(): number;
}

export function mockLitellm(opts: MockLitellmOptions): MockLitellmHandle {
  const urlMatch = opts.urlMatch ?? "/chat/completions";
  const status = opts.status ?? 200;

  const handle = installMockFetch(async (url) => {
    if (!url.includes(urlMatch)) {
      throw new Error(`Unexpected fetch to non-LiteLLM URL: ${url}`);
    }
    return jsonResponse(opts.response, { status });
  });

  return {
    ...handle,
    parsedBodies(): unknown[] {
      return handle.calls
        .filter((c) => c.url.includes(urlMatch))
        .map((c) => {
          const body = c.init?.body;
          if (typeof body === "string") return JSON.parse(body);
          return body;
        });
    },
    callCount(): number {
      return handle.calls.filter((c) => c.url.includes(urlMatch)).length;
    },
  };
}
