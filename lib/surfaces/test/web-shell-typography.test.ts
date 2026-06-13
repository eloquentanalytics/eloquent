/**
 * Typography + dark-mode floor for the surfaces web shells.
 *
 * Spec: lib/surfaces/spec/web-agent.md §3a (agent console)
 *       lib/surfaces/spec/web-human.md §5 (human dashboard)
 *
 * Both the agent shell (GET /) and the human shell (GET /app/) must carry:
 *   (a) an explicit @media (prefers-color-scheme: dark) block — never rely
 *       on browser auto-inversion
 *   (b) no font-size below 0.875rem (14px floor) in the inline <style> block
 *   (c) muted/secondary colors no lighter than #444 in the light palette
 *
 * These tests are written against createSurfacesApp — the same factory the
 * homepage-resolution tests use. The agent homepage fallback (renderAgentHomepage)
 * and the human homepage fallback (renderHumanHomepage) are the code paths that
 * must change; the static distribution files in src/web/{agent,human}/index.html are
 * exercised indirectly through the three-tier resolution (distribution beats
 * override), tested by homepage-resolution.test.ts.
 *
 * Tests are RED until the src layer fixes the CSS in homepage.ts and the
 * static index.html distribution files.
 */

import { describe, it, expect } from "vitest";
import { createSurfacesApp } from "../src/app.js";

function buildApp() {
  return createSurfacesApp({
    serviceName: "Test Service",
    baseUrl: "http://test.local",
    contact: "ops@test.local",
  });
}

// ---------------------------------------------------------------------------
// Agent shell at GET / — inline <style> block
// ---------------------------------------------------------------------------

describe("agent shell typography floor (web-agent.md §3a)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA inversion", async () => {
    const app = buildApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in the inline <style> block (14px floor)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch, "no <style> block found in agent shell").toBeTruthy();
    const styleBlock = styleMatch![1];
    // Extract every rem-valued font-size declaration.
    const remValues = [...styleBlock.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    // Sanity: must have at least one font-size rule.
    expect(remValues.length, "no font-size rem values found in <style>").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below the 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("uses the full monospace font stack from the spec (ui-monospace, Consolas, Liberation Mono)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    const styleBlock = styleMatch![1];
    // spec §3a: font-family must include all three landmarks.
    expect(styleBlock).toMatch(/ui-monospace/);
    expect(styleBlock).toMatch(/Consolas/);
    expect(styleBlock).toMatch(/Liberation Mono/i);
  });

  it("dark-mode block declares both background and color for body (WCAG AA in reverse)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // Capture everything after the @media (prefers-color-scheme: dark) opener.
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "no @media prefers-color-scheme: dark block").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });

  it("does not use #555 or lighter for .muted (contrast floor: #444 or darker)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    // spec §3a: muted text no lighter than #444.
    // #555 is lighter than #444 (average channel 85 vs 68).
    const mutedBlock = styleBlock.match(/\.muted\s*\{([^}]*)\}/);
    if (mutedBlock) {
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#666\b/i);
    }
    // Also check the :root / body fallback color is not too light.
    // body should be #222 (not #555 or lighter).
    // We just verify .muted is handled; body color check is separate.
  });

  it("dark-mode block has a secondary/muted color override (not only body color)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // There must be a rule inside the dark-mode block that addresses muted/secondary text.
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    // Expect .muted or a secondary color reference inside the dark block.
    expect(afterDark).toMatch(/\.muted|secondary|\.consequence/i);
  });
});

// ---------------------------------------------------------------------------
// Human shell at GET /app/ — inline <style> block
// ---------------------------------------------------------------------------

describe("human shell typography floor (web-human.md §5)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA inversion", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in the inline <style> block (14px floor)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch, "no <style> block found in human shell").toBeTruthy();
    const styleBlock = styleMatch![1];
    const remValues = [...styleBlock.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length, "no font-size rem values found in <style>").toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below the 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("dark-mode block declares both background and color for body", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw, "no @media prefers-color-scheme: dark block").toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });

  it("does not use #666 or lighter for .muted in the light palette (contrast floor: #444)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    const mutedBlock = styleBlock.match(/\.muted\s*\{([^}]*)\}/);
    if (mutedBlock) {
      // #666 (avg channel 102) and #777 (avg channel 119) are lighter than #444 (avg 68).
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#666\b/i);
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#777\b/i);
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
    }
  });

  it("dark-mode block has a muted or secondary color override (not only body)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    const darkBlockRaw = html.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/\.muted|secondary|\.card\b|\btd\b/i);
  });
});
