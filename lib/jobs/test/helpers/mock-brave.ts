import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SearchBackend, SearchResult } from "../../src/search/types.js";
import { installMockFetch, jsonResponse, type MockFetchHandle } from "./mock-fetch.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(THIS_DIR, "../fixtures/search/brave-responses");

export function loadBraveFixture(name: string): unknown {
  const file = path.join(FIXTURE_DIR, `${name}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

export interface ScriptedBraveOptions {
  /** Sequence of results to return on successive calls. */
  sequence?: SearchResult[][];
  /** Fixed results for every call (ignored if `sequence` is provided). */
  fixed?: SearchResult[];
  /** Throw this error on every call. */
  throws?: unknown;
}

export interface ScriptedBrave extends SearchBackend {
  callCount(): number;
  queries(): string[];
}

/** Minimal scripted SearchBackend with call counting. Never touches HTTP. */
export function scriptedBraveBackend(
  opts: ScriptedBraveOptions = {}
): ScriptedBrave {
  const queries: string[] = [];
  let i = 0;
  return {
    async search(query: string): Promise<SearchResult[]> {
      queries.push(query);
      if (opts.throws !== undefined) throw opts.throws;
      if (opts.sequence) {
        const out = opts.sequence[Math.min(i, opts.sequence.length - 1)];
        i++;
        return out;
      }
      return opts.fixed ?? [];
    },
    callCount: () => queries.length,
    queries: () => [...queries],
  };
}

export interface InstallBraveFetchOptions {
  /** The JSON body to return. */
  body?: unknown;
  /** Load a fixture by name (e.g. "typical"). Overrides `body` if both set. */
  fixture?: string;
  status?: number;
  /** Optional delay (ms) applied before resolving — simulates latency. */
  delayMs?: number;
}

/**
 * Install a global-fetch stub that answers requests to the Brave endpoint with
 * the given response body or fixture. Returns the standard mock handle so
 * callers can inspect captured calls. The real Brave endpoint is never hit.
 */
export function installBraveFetchStub(
  opts: InstallBraveFetchOptions = {}
): MockFetchHandle {
  const body = opts.fixture ? loadBraveFixture(opts.fixture) : (opts.body ?? {});
  const status = opts.status ?? 200;
  return installMockFetch(async (url) => {
    if (!url.includes("brave.com")) {
      throw new Error(`Unexpected fetch to non-Brave URL: ${url}`);
    }
    if (opts.delayMs) {
      await new Promise((r) => setTimeout(r, opts.delayMs));
    }
    return jsonResponse(body, { status });
  });
}
