/**
 * web-shells.test.ts — Typography + dark-mode floor for the models web shells.
 *
 * Spec authority:
 *   - Agent console: lib/models/spec/web-agent.md (All styling block, §1)
 *   - Human dashboard: lib/models/spec/web-human.md §7
 *
 * These tests are written against the SPEC only (test layer written before
 * reading src — see impl discipline). They fail RED until the src commit
 * rewrites the CSS/markup to satisfy the spec requirements.
 *
 * Assertions:
 *   Agent shell (inline <style> in index.html):
 *     - @media (prefers-color-scheme: dark) block present
 *     - No font-size below 0.875rem
 *     - Muted/secondary colors ≤ #444 in light mode
 *     - Dark block declares both background and color
 *     - Full monospace font stack (ui-monospace + "Courier New" + monospace)
 *
 *   Human shell (styles.css):
 *     - @media (prefers-color-scheme: dark) block present
 *     - No font-size below 0.875rem
 *     - --muted variable ≤ #444 average channel (not the current #5b6470)
 *     - Dark block declares both background and color
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, "..", "src", "web");
const AGENT_HTML_PATH = resolve(WEB_DIR, "agent", "index.html");
const HUMAN_CSS_PATH = resolve(WEB_DIR, "human", "styles.css");

function readAgentHtml(): string {
  return readFileSync(AGENT_HTML_PATH, "utf-8");
}

function readHumanCss(): string {
  return readFileSync(HUMAN_CSS_PATH, "utf-8");
}

function extractStyleBlock(html: string): string {
  const m = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  if (!m) throw new Error("No <style> block found in agent HTML");
  return m[1];
}

// ---------------------------------------------------------------------------
// Agent shell — spec: web-agent.md "All styling" block
// ---------------------------------------------------------------------------

describe("agent shell typography floor (web-agent.md — All styling)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA inversion", () => {
    const html = readAgentHtml();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem (14px floor)", () => {
    const html = readAgentHtml();
    const style = extractStyleBlock(html);
    const remValues = [...style.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length, "must have at least one font-size in rem").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("uses the full monospace font stack (ui-monospace … 'Courier New' … monospace)", () => {
    const html = readAgentHtml();
    const style = extractStyleBlock(html);
    expect(style).toMatch(/ui-monospace/);
    expect(style).toMatch(/Courier New/i);
    expect(style, "must end with generic 'monospace'").toMatch(/\bmonospace\b/);
  });

  it("muted/secondary color is #444 or darker (contrast floor: nothing informative lighter than #444)", () => {
    const html = readAgentHtml();
    const style = extractStyleBlock(html);
    // Find .muted color declaration and ensure it is dark enough.
    // #444 in decimal: r=g=b=68; average ≤ 68 passes.
    const mutedBlock = style.match(/\.muted\s*\{([^}]*)\}/);
    expect(mutedBlock, ".muted rule not found in agent style block").toBeTruthy();
    const colorDecl = mutedBlock![1].match(/\bcolor\s*:\s*(#[0-9a-fA-F]{3,6})\b/);
    expect(colorDecl, ".muted color declaration not found").toBeTruthy();
    const hex = colorDecl![1];
    const full =
      hex.length === 4
        ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
        : hex;
    const r = parseInt(full.slice(1, 3), 16);
    const g = parseInt(full.slice(3, 5), 16);
    const b = parseInt(full.slice(5, 7), 16);
    const avg = (r + g + b) / 3;
    expect(
      avg,
      `agent .muted color ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68)`,
    ).toBeLessThanOrEqual(68);
  });

  it("dark-mode block declares both a background and a color override", () => {
    const html = readAgentHtml();
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "@media prefers-color-scheme: dark not found").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark, "dark block must declare background").toMatch(/background/i);
    expect(afterDark, "dark block must declare color").toMatch(/\bcolor\s*:/i);
  });
});

// ---------------------------------------------------------------------------
// Human shell — spec: web-human.md §7
// ---------------------------------------------------------------------------

describe("human shell typography floor (web-human.md §7)", () => {
  it("styles.css ships an explicit @media (prefers-color-scheme: dark) block", () => {
    const css = readHumanCss();
    expect(css).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("styles.css declares no font-size below 0.875rem (14px floor)", () => {
    const css = readHumanCss();
    const remValues = [...css.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length, "must have at least one font-size in rem").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("--muted CSS variable is #444 or darker (contrast floor; #5b6470 is too light)", () => {
    const css = readHumanCss();
    const mutedVar = css.match(/--muted\s*:\s*(#[0-9a-fA-F]{3,6})\b/i);
    expect(mutedVar, "--muted variable not found in styles.css").toBeTruthy();
    const hex = mutedVar![1];
    const full =
      hex.length === 4
        ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
        : hex;
    const r = parseInt(full.slice(1, 3), 16);
    const g = parseInt(full.slice(3, 5), 16);
    const b = parseInt(full.slice(5, 7), 16);
    const avg = (r + g + b) / 3;
    // #444 average = 68; must be ≤ 68 to meet the floor.
    expect(
      avg,
      `--muted ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68)`,
    ).toBeLessThanOrEqual(68);
  });

  it("dark-mode block in styles.css declares both background and color", () => {
    const css = readHumanCss();
    const darkBlockRaw = css.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "@media prefers-color-scheme: dark not found in styles.css").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark, "dark block must declare background").toMatch(/background/i);
    expect(afterDark, "dark block must declare color").toMatch(/\bcolor\s*:/i);
  });
});
