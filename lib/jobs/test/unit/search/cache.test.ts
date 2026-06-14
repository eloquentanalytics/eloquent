import { describe, it, expect } from "vitest";
import { TtlLru } from "../../../src/search/cache.js";

describe("TtlLru", () => {
  it("stores and retrieves values", () => {
    const c = new TtlLru<string>(3, 60_000);
    c.set("a", "1");
    expect(c.get("a")).toBe("1");
  });

  it("returns undefined after TTL expiry", () => {
    let now = 1000;
    const c = new TtlLru<string>(3, 100, () => now);
    c.set("a", "1");
    expect(c.get("a")).toBe("1");
    now = 1000 + 101;
    expect(c.get("a")).toBeUndefined();
  });

  it("evicts the least-recently-used entry when full", () => {
    const c = new TtlLru<string>(2, 60_000);
    c.set("a", "1");
    c.set("b", "2");
    // Access "a" so "b" becomes LRU.
    expect(c.get("a")).toBe("1");
    c.set("c", "3");
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe("1");
    expect(c.get("c")).toBe("3");
  });

  it("re-setting updates the value and resets recency", () => {
    const c = new TtlLru<string>(2, 60_000);
    c.set("a", "1");
    c.set("b", "2");
    c.set("a", "10"); // a is now MRU, b is LRU
    c.set("c", "3"); // evicts b
    expect(c.get("a")).toBe("10");
    expect(c.get("b")).toBeUndefined();
    expect(c.get("c")).toBe("3");
  });

  it("clears all entries", () => {
    const c = new TtlLru<string>(3, 60_000);
    c.set("a", "1");
    c.set("b", "2");
    c.clear();
    expect(c.size()).toBe(0);
    expect(c.get("a")).toBeUndefined();
  });

  it("rejects zero or negative max size", () => {
    expect(() => new TtlLru(0, 1000)).toThrow();
    expect(() => new TtlLru(-1, 1000)).toThrow();
  });
});
