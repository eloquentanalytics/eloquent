/**
 * web-shells.test.ts — typography + dark-mode floor (SPEC §11, page-design/styling)
 *
 * These tests verify the hard gates that both web shells must meet:
 *   - agent console (src/web/agent/index.html): inline <style> block
 *   - human dashboard (src/web/human/styles.css): external stylesheet
 *
 * Tests are written against the spec (SPEC §11 §§page-design/styling), NOT
 * the current source files. They will fail until the CSS is updated in the
 * src layer. Reading the source before writing tests would invert this.
 *
 * Gates:
 *   (a) @media (prefers-color-scheme: dark) block present in agent shell
 *   (b) No font-size below 0.875rem in agent shell inline <style>
 *   (c) Muted text ≤ #444 (contrast floor) in agent shell
 *   (d) @media (prefers-color-scheme: dark) block present in styles.css
 *   (e) No font-size below 0.875rem in styles.css
 *   (f) color-scheme declares both light and dark in styles.css
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(__dirname, "../src/web");

const agentHtml = readFileSync(resolve(webRoot, "agent/index.html"), "utf-8");
const humanCss = readFileSync(resolve(webRoot, "human/styles.css"), "utf-8");

// ---------------------------------------------------------------------------
// Helper: extract the inline <style> block from an HTML string
// ---------------------------------------------------------------------------
function extractStyleBlock(html: string): string {
  const m = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  if (!m) throw new Error("No <style> block found in HTML");
  return m[1];
}

// ---------------------------------------------------------------------------
// Helper: parse rem values from font-size declarations
// ---------------------------------------------------------------------------
function remValues(css: string): number[] {
  return [...css.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map((m) =>
    parseFloat(m[1]),
  );
}

// ===========================================================================
// Agent console — inline <style> block (SPEC §11, agent console gates)
// ===========================================================================
describe("agent shell (src/web/agent/index.html) — typography + dark-mode floor (SPEC §11)", () => {
  it("(a) ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA auto-inversion", () => {
    expect(agentHtml).toMatch(
      /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/,
    );
  });

  it("(b) no font-size below 0.875rem in the inline <style> block (14px floor)", () => {
    const styleBlock = extractStyleBlock(agentHtml);
    const vals = remValues(styleBlock);
    expect(vals.length).toBeGreaterThan(0);
    for (const val of vals) {
      expect(val, `font-size ${val}rem is below the 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("(c) muted/secondary text color is #444 or darker in light mode (WCAG AA floor)", () => {
    const styleBlock = extractStyleBlock(agentHtml);
    // Only check .muted rules that appear BEFORE the dark-mode media query
    // (dark-mode overrides are allowed to be lighter — that is the point).
    const darkMediaIdx = styleBlock.search(/@media[^{]*prefers-color-scheme[^{]*:\s*dark/i);
    const lightPart = darkMediaIdx >= 0 ? styleBlock.slice(0, darkMediaIdx) : styleBlock;
    const mutedRules = [...lightPart.matchAll(/\.muted\s*\{([^}]*)\}/gi)];
    // Must have at least one .muted rule in the light section
    expect(mutedRules.length).toBeGreaterThan(0);
    for (const rule of mutedRules) {
      const colorMatch = rule[1].match(/\bcolor\s*:\s*(#[0-9a-f]{3,6})\b/i);
      if (colorMatch) {
        const hex = colorMatch[1];
        const full =
          hex.length === 4
            ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
            : hex;
        const r = parseInt(full.slice(1, 3), 16);
        const g = parseInt(full.slice(3, 5), 16);
        const b = parseInt(full.slice(5, 7), 16);
        const avg = (r + g + b) / 3;
        // #444 has average channel value of 68 — must be <= 68
        expect(
          avg,
          `.muted color ${hex} (avg channel ${avg.toFixed(1)}) is lighter than the #444 floor (avg 68)`,
        ).toBeLessThanOrEqual(68);
      }
    }
  });

  it("dark-mode block declares both a background and a color (not partial inversion)", () => {
    const darkMatch = agentHtml.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkMatch, "no dark-mode block found").toBeTruthy();
    const afterDark = darkMatch![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });

  it("uses the monospace font stack (ui-monospace, SFMono-Regular, Menlo)", () => {
    const styleBlock = extractStyleBlock(agentHtml);
    expect(styleBlock).toMatch(/ui-monospace/);
    expect(styleBlock).toMatch(/SFMono-Regular/i);
    expect(styleBlock).toMatch(/Menlo/i);
  });
});

// ===========================================================================
// Human dashboard — src/web/human/styles.css (SPEC §11, human dashboard gates)
// ===========================================================================
describe("human shell (src/web/human/styles.css) — typography + dark-mode floor (SPEC §11)", () => {
  it("(d) ships an explicit @media (prefers-color-scheme: dark) block", () => {
    expect(humanCss).toMatch(
      /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/,
    );
  });

  it("(e) no font-size below 0.875rem (14px floor)", () => {
    const vals = remValues(humanCss);
    expect(vals.length).toBeGreaterThan(0);
    for (const val of vals) {
      expect(val, `font-size ${val}rem is below the 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("(f) color-scheme declaration includes both light and dark", () => {
    // Must NOT be just "color-scheme: light"
    expect(humanCss).toMatch(/color-scheme\s*:\s*light\s+dark/);
  });

  it("dark-mode block declares both a background and a color", () => {
    const darkMatch = humanCss.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkMatch, "no dark-mode block found in styles.css").toBeTruthy();
    const afterDark = darkMatch![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });

  it("--muted variable is #444 or darker (contrast floor — current #5b6470 is too light)", () => {
    const mutedVar = humanCss.match(/--muted\s*:\s*(#[0-9a-f]{3,6})\b/i);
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
    // #444 average channel = 68; must be ≤ 68 to meet the floor
    expect(
      avg,
      `--muted ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68)`,
    ).toBeLessThanOrEqual(68);
  });
});
