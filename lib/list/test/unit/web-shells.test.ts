/**
 * web-shells.test.ts — typography + dark-mode floor for list web shells.
 *
 * Spec: lib/list/spec/web-agent.md §2.1 (agent) and §3 (human).
 *
 * Reads the static HTML and CSS files directly — no server needed. Tests are
 * written against the spec and fail (red) until the src changes lift every
 * sub-0.875rem font-size, replace #555 with #444, and add the dark-mode block.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT_HTML = resolve(HERE, "..", "..", "src", "web", "agent", "index.html");
const HUMAN_CSS = resolve(HERE, "..", "..", "src", "web", "human", "styles.css");

function loadAgentHtml(): string {
  return readFileSync(AGENT_HTML, "utf-8");
}

function loadHumanCss(): string {
  return readFileSync(HUMAN_CSS, "utf-8");
}

// ---------------------------------------------------------------------------
// Agent shell — inline <style> block (web-agent.md §2.1)
// ---------------------------------------------------------------------------

describe("agent shell typography floor (web-agent.md §2.1)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA auto-inversion", () => {
    const html = loadAgentHtml();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in the inline <style> block (14px floor)", () => {
    const html = loadAgentHtml();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch, "inline <style> block must exist").toBeTruthy();
    const styleBlock = styleMatch![1];
    const remValues = [
      ...styleBlock.matchAll(/font-size\s*:\s*([\d.]+)rem/gi),
    ].map((m) => parseFloat(m[1]));
    expect(remValues.length, "style block must contain at least one font-size declaration").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(
        val,
        `font-size ${val}rem is below the 0.875rem floor (spec §2.1)`,
      ).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("does not use #555 for .muted or .consequence — contrast floor requires #444 or darker", () => {
    const html = loadAgentHtml();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch, "inline <style> block must exist").toBeTruthy();
    const styleBlock = styleMatch![1];
    const mutedBlock = styleBlock.match(/\.muted\s*\{([^}]*)\}/);
    const consequenceBlock = styleBlock.match(/\.consequence\s*\{([^}]*)\}/);
    if (mutedBlock) {
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
    }
    if (consequenceBlock) {
      expect(consequenceBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
    }
  });

  it("dark-mode block declares both a background and a color (not just one)", () => {
    const html = loadAgentHtml();
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "dark-mode @media block must exist").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });
});

// ---------------------------------------------------------------------------
// Human shell — external styles.css (web-agent.md §3)
// ---------------------------------------------------------------------------

describe("human shell typography floor (web-agent.md §3)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block in styles.css", () => {
    const css = loadHumanCss();
    expect(css).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in styles.css (14px floor)", () => {
    const css = loadHumanCss();
    const remValues = [...css.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length, "styles.css must contain at least one font-size declaration").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(
        val,
        `font-size ${val}rem is below the 0.875rem floor (spec §3)`,
      ).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("--muted variable is #444 or darker (contrast floor; #5b6470 is too light)", () => {
    const css = loadHumanCss();
    const mutedVar = css.match(/--muted\s*:\s*(#[0-9a-f]{3,6})\b/i);
    expect(mutedVar, "--muted variable must exist in styles.css").toBeTruthy();
    const hex = mutedVar![1];
    // Expand 3-digit to 6-digit.
    const full =
      hex.length === 4
        ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
        : hex;
    const r = parseInt(full.slice(1, 3), 16);
    const g = parseInt(full.slice(3, 5), 16);
    const b = parseInt(full.slice(5, 7), 16);
    const avg = (r + g + b) / 3;
    // #444 average channel = 68; must be ≤ 68 to meet the floor.
    expect(
      avg,
      `--muted ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68) — spec §3 requires #444 or darker`,
    ).toBeLessThanOrEqual(68);
  });

  it("dark-mode block declares both a background and a color in styles.css", () => {
    const css = loadHumanCss();
    const darkBlockRaw = css.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "dark-mode @media block must exist in styles.css").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });
});
