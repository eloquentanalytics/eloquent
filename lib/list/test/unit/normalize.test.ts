import { describe, it, expect } from "vitest";
import { normalize, sharesSubstring } from "../../src/lib/normalize.js";

describe("normalize", () => {
  it("lowercases", () => {
    expect(normalize("Acme")).toBe("acme");
    expect(normalize("FOO BAR")).toBe("foo bar");
  });

  it("strips punctuation", () => {
    expect(normalize("acme, inc.")).toBe("acme");
    expect(normalize("foo/bar!?")).toBe("foo bar");
    expect(normalize("a&b—c")).toBe("a b c");
  });

  it("collapses whitespace", () => {
    expect(normalize("  foo   bar  ")).toBe("foo bar");
    expect(normalize("foo\tbar\nbaz")).toBe("foo bar baz");
  });

  it("drops trailing 'inc' suffix (case-insensitive)", () => {
    expect(normalize("Acme Inc")).toBe("acme");
    expect(normalize("ACME INC")).toBe("acme");
    expect(normalize("acme inc")).toBe("acme");
  });

  it("drops trailing 'ltd' suffix", () => {
    expect(normalize("Acme Ltd")).toBe("acme");
    expect(normalize("ACME LTD")).toBe("acme");
  });

  it("drops trailing 'llc' suffix", () => {
    expect(normalize("Acme LLC")).toBe("acme");
    expect(normalize("acme llc")).toBe("acme");
  });

  it("drops trailing 'corp' suffix", () => {
    expect(normalize("Acme Corp")).toBe("acme");
    expect(normalize("ACME CORP")).toBe("acme");
  });

  it("drops trailing 'corporation' suffix", () => {
    expect(normalize("Acme Corporation")).toBe("acme");
    expect(normalize("ACME CORPORATION")).toBe("acme");
  });

  it("drops trailing 'gmbh' suffix", () => {
    expect(normalize("Acme GmbH")).toBe("acme");
    expect(normalize("acme gmbh")).toBe("acme");
  });

  it("does not strip non-trailing occurrences of those words", () => {
    // "LLC Holdings" — the suffix is not at the tail.
    expect(normalize("LLC Holdings")).toBe("llc holdings");
    // Tail-stripping still applies for the reverse.
    expect(normalize("Holdings LLC")).toBe("holdings");
    // "Inc" embedded mid-string stays put.
    expect(normalize("Inc Magazine")).toBe("inc magazine");
  });
});

describe("sharesSubstring", () => {
  it("returns true when overlap >= minLen", () => {
    expect(sharesSubstring("abcdef", "xxabcdefxx", 6)).toBe(true);
    expect(sharesSubstring("foobarbaz", "qux foobar quux", 6)).toBe(true);
    // Exact-length window matches.
    expect(sharesSubstring("abcdef", "abcdef", 6)).toBe(true);
  });

  it("returns false when overlap is below minLen", () => {
    // Five-char overlap with minLen=6.
    expect(sharesSubstring("abcde", "abcde", 6)).toBe(false);
    // No common 6-char run at all.
    expect(sharesSubstring("abcdef", "ghijkl", 6)).toBe(false);
    // Almost a 6-char match but the seventh char diverges and the
    // five-char window isn't enough.
    expect(sharesSubstring("abcdex", "abcdey", 6)).toBe(false);
  });

  it("returns false when either string is shorter than minLen", () => {
    expect(sharesSubstring("abc", "abcdefghi", 6)).toBe(false);
    expect(sharesSubstring("abcdefghi", "abc", 6)).toBe(false);
  });
});
