import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { BraveBackend } from "../../../src/search/brave.js";
import {
  SearchAuthError,
  SearchBackendError,
  SearchRateLimitError,
} from "../../../src/search/types.js";
import { installBraveFetchStub, loadBraveFixture } from "../../helpers/mock-brave.js";
import type { MockFetchHandle } from "../../helpers/mock-fetch.js";

let handle: MockFetchHandle | undefined;

afterEach(() => {
  handle?.restore();
  handle = undefined;
});

describe("BraveBackend", () => {
  it("parses a typical response into canonical SearchResults", async () => {
    handle = installBraveFetchStub({ fixture: "typical" });
    const backend = new BraveBackend({ apiKey: "test-key" });

    const results = await backend.search("paris");

    expect(results.length).toBe(5);
    expect(results[0]).toMatchObject({
      url: "https://example.com/",
      title: "Example Domain — canonical placeholder",
      snippet: "This domain is for use in illustrative examples in documents.",
      published: "2024-11-03",
    });
    // page_age is preferred over age
    expect(results[1].published).toBe("2026-04-15");
  });

  it("normalizes human-readable dates to ISO", async () => {
    handle = installBraveFetchStub({ fixture: "typical" });
    const backend = new BraveBackend({ apiKey: "test-key" });
    const results = await backend.search("anything");
    // "March 29, 2026" should parse
    const reuters = results.find((r) => r.url.includes("reuters"));
    expect(reuters?.published).toBe("2026-03-29");
  });

  it("skips results missing url or title, tolerates missing description/age", async () => {
    handle = installBraveFetchStub({ fixture: "missing-fields" });
    const backend = new BraveBackend({ apiKey: "test-key" });
    const results = await backend.search("anything");

    // Three valid entries: a, b, d
    expect(results.length).toBe(3);
    // Missing description becomes empty string
    const a = results.find((r) => r.url.endsWith("/a"));
    expect(a?.snippet).toBe("");
    // Missing age → no published
    expect(results.every((r) => r.published === undefined)).toBe(true);
  });

  it("returns empty array for empty results", async () => {
    handle = installBraveFetchStub({ fixture: "empty" });
    const backend = new BraveBackend({ apiKey: "test-key" });
    const results = await backend.search("no hits");
    expect(results).toEqual([]);
  });

  it("maps 401 to SearchAuthError", async () => {
    handle = installBraveFetchStub({ fixture: "err-401", status: 401 });
    const backend = new BraveBackend({ apiKey: "bad" });
    await expect(backend.search("q")).rejects.toBeInstanceOf(SearchAuthError);
  });

  it("maps 403 to SearchAuthError", async () => {
    handle = installBraveFetchStub({ fixture: "err-401", status: 403 });
    const backend = new BraveBackend({ apiKey: "bad" });
    await expect(backend.search("q")).rejects.toBeInstanceOf(SearchAuthError);
  });

  it("maps 429 to SearchRateLimitError", async () => {
    handle = installBraveFetchStub({ fixture: "err-429", status: 429 });
    const backend = new BraveBackend({ apiKey: "k" });
    await expect(backend.search("q")).rejects.toBeInstanceOf(SearchRateLimitError);
  });

  it("maps 500 to SearchBackendError", async () => {
    handle = installBraveFetchStub({ fixture: "err-500", status: 500 });
    const backend = new BraveBackend({ apiKey: "k" });
    await expect(backend.search("q")).rejects.toBeInstanceOf(SearchBackendError);
  });

  it("sends the query as the `q` param with count=5", async () => {
    handle = installBraveFetchStub({ fixture: "typical" });
    const backend = new BraveBackend({ apiKey: "k" });
    await backend.search("paris weather");

    expect(handle.calls.length).toBe(1);
    const url = new URL(handle.calls[0].url);
    expect(url.searchParams.get("q")).toBe("paris weather");
    expect(url.searchParams.get("count")).toBe("5");
    // The subscription header should be set
    const init = handle.calls[0].init;
    const headers = new Headers(init?.headers as HeadersInit);
    expect(headers.get("x-subscription-token")).toBe("k");
  });

  it("aborts at the configured timeout", async () => {
    handle = installBraveFetchStub({ fixture: "typical", delayMs: 200 });
    const backend = new BraveBackend({ apiKey: "k", timeoutMs: 20 });
    await expect(backend.search("q")).rejects.toThrow();
  });

  it("does not choke on completely unexpected response shape", async () => {
    handle = installBraveFetchStub({ body: { weird: true } });
    const backend = new BraveBackend({ apiKey: "k" });
    const results = await backend.search("q");
    expect(results).toEqual([]);
    // Keep the fixture-load helper reachable (smoke test)
    expect(loadBraveFixture("empty")).toBeDefined();
  });
});
