/**
 * Task 45 — unit tests for the agent shell at GET /.
 *
 * Spec: lib/jobs/spec/web-agent.md.
 *
 * These tests are written against a `mountWeb(app, opts)` helper that the
 * src bucket will export from `src/web/mount.ts`. They fail against
 * current main because that helper, the shell HTML, and the asset routes
 * do not yet exist.
 *
 * Assertions:
 *   - GET /                       → 200, text/html; charset=utf-8
 *   - GET /_agent/app.js          → 200, javascript content-type
 *   - The HTML carries the required four-questions structure (h1, purpose,
 *     "next actions" / capability list, post-auth context placeholder,
 *     consequence text on every write button).
 *   - Native landmarks present (header, nav, main, footer).
 *   - At least one real <table> with <caption> + <th scope="col">.
 *   - Visible-equivalence: no white-on-white text, no hidden contradictory
 *     instructions, no aria-hidden on focusable content.
 *   - No frameworks (script count ≤ 2; <link rel="stylesheet"> count ≤ 0
 *     for the agent shell — its style block is inline per spec §5).
 */

import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { mountWeb } from "../../../src/web/mount.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = resolve(HERE, "..", "..", "..", "src", "web", "agent");
const HUMAN_DIR = resolve(HERE, "..", "..", "..", "src", "web", "human");

function buildApp() {
  const app = new OpenAPIHono();
  mountWeb(app, { agentDir: AGENT_DIR, humanDir: HUMAN_DIR });
  return app;
}

describe("agent shell at GET / (web-agent.md)", () => {
  it("serves 200 with text/html; charset=utf-8 at /", async () => {
    const app = buildApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(
      /^text\/html;\s*charset=utf-8/i,
    );
  });

  it("carries the required <h1> 'Eloquent Jobs — Job Board Console'", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/<h1[^>]*>\s*Eloquent Jobs[^<]*Job Board Console/i);
  });

  it("has native landmark structure (header, nav, main, footer)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/<header[\s>]/);
    expect(html).toMatch(/<nav[\s>]/);
    expect(html).toMatch(/<main\b/);
    expect(html).toMatch(/<footer[\s>]/);
    // Primary nav is labeled "Primary" per web-agent.md §3.
    expect(html).toMatch(/aria-label="Primary"/);
  });

  it("answers the four questions near the top of <main>", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // What this is — h1 + purpose paragraph
    expect(html).toMatch(/<p class="purpose"|<p[^>]*data-purpose/);
    // What you can do — next actions / capabilities list
    expect(html.toLowerCase()).toMatch(/(next actions?|capabilit)/);
    // What happens if you act — consequence text near write buttons
    expect(html).toMatch(/aria-describedby="[^"]+"/);
  });

  it("has at least one real <table> with <caption> and <th scope=\"col\">", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/<table[\s>][\s\S]*?<caption>/);
    expect(html).toMatch(/<th\s+scope="col"/);
  });

  it("carries a Connect-with-key form (sessionStorage path)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // Form must have a password-typed input for the API key.
    expect(html).toMatch(/<input[^>]*type="password"/);
    // The visible label says "API key" (eqk-... hint).
    expect(html).toMatch(/API key/);
  });

  it("links to the human shell at /app/", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/href="\/app\/?"/);
  });

  it("links to the discovery endpoints (llms.txt, openapi)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/href="\/llms\.txt"/);
    expect(html).toMatch(/href="\/(openapi\.json|api\/openapi)"/);
  });

  it("emits an HTML comment addressed to automated clients (visible-equivalent)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // The comment must mention the agent console / automation, mirroring
    // account's agent shell pattern.
    expect(html).toMatch(/<!--[\s\S]*?automated clients?[\s\S]*?-->/i);
  });

  it("does not contain hidden adversarial text (no white-on-white / left:-9999px / font-size:0)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // Visible-equivalence rule: no cloaking, no off-screen prompt-injection text.
    // White-on-white: scan each CSS declaration block and reject any that
    // sets both color and background to white. Tolerate newlines + line
    // continuations but stop at the closing brace so unrelated rules don't
    // bleed together.
    const blocks = html.match(/\{[^{}]*\}/g) ?? [];
    for (const blk of blocks) {
      const hasWhiteText = /color:\s*(#fff(?:fff)?\b|white\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))/i.test(blk);
      const hasWhiteBg = /background(?:-color)?:\s*(?:[^;]*?\s)?(#fff(?:fff)?\b|white\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))/i.test(blk);
      expect(hasWhiteText && hasWhiteBg, `white-on-white in CSS block: ${blk}`).toBe(false);
    }
    expect(html).not.toMatch(/left:\s*-9999px/i);
    expect(html).not.toMatch(/font-size:\s*0\b/i);
    // Also reject opacity:0 paired with absolute positioning (common
    // off-screen / invisible-text idiom).
    expect(html).not.toMatch(/opacity:\s*0[^.\d]/i);
  });

  it("does not put aria-hidden on any focusable content", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // We don't have a DOM here, but we can grep for the obvious mistakes:
    // aria-hidden="true" within a few chars of <button, <a, <input, etc.
    expect(html).not.toMatch(
      /aria-hidden="true"[^>]*>[\s\S]{0,40}(<button|<a |<input|<select|<textarea)/i,
    );
    expect(html).not.toMatch(
      /(<button|<a |<input|<select|<textarea)[^>]*aria-hidden="true"/i,
    );
  });

  it("has minimal framework footprint (script count ≤ 2; no external stylesheet)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const scriptCount = (html.match(/<script\b/gi) ?? []).length;
    expect(scriptCount).toBeLessThanOrEqual(2);
    const linkCss = (html.match(/<link[^>]*rel=["']stylesheet["']/gi) ?? [])
      .length;
    // Agent shell uses an inline <style> block; no external stylesheets.
    expect(linkCss).toBe(0);
  });
});

describe("agent shell typography floor (web-agent.md §5.1)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block (never relies on UA inversion)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem (14px floor per spec §5.1)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    // Extract every font-size value from the inline <style> block.
    // The style block ends at </style>; we only check the block, not inline attrs.
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    // Find all rem values from font-size declarations.
    const remValues = [...styleBlock.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length).toBeGreaterThan(0); // sanity: must have some
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("uses the full monospace font stack from the spec (not just a partial stack)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    const styleBlock = styleMatch![1];
    // spec §5.1: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace
    expect(styleBlock).toMatch(/ui-monospace/);
    expect(styleBlock).toMatch(/Consolas/);
    expect(styleBlock).toMatch(/Liberation Mono/i);
  });

  it("does not use #555 for .muted or .consequence colors (contrast floor: #444 or darker)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    // Find .muted and .consequence color declarations.
    const mutedBlock = styleBlock.match(/\.muted\s*\{([^}]*)\}/);
    const consequenceBlock = styleBlock.match(/\.consequence\s*\{([^}]*)\}/);
    if (mutedBlock) {
      expect(mutedBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
    }
    if (consequenceBlock) {
      expect(consequenceBlock[1]).not.toMatch(/color\s*:\s*#555\b/i);
    }
  });

  it("dark-mode block declares background and color (not just one or the other)", async () => {
    const app = buildApp();
    const res = await app.request("/");
    const html = await res.text();
    const darkMatch = html.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*?)^\}/m);
    // Allow a broader capture of the dark block content.
    const darkBlockRaw = html.match(/@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i);
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    // The dark block must mention at least one background and one color.
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });
});

describe("agent shell static asset (GET /_agent/app.js)", () => {
  it("serves 200 with a javascript content-type", async () => {
    const app = buildApp();
    const res = await app.request("/_agent/app.js");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/(text|application)\/javascript/);
  });

  it("is a plain ESM module (no framework imports)", async () => {
    const app = buildApp();
    const res = await app.request("/_agent/app.js");
    const js = await res.text();
    // The served asset is exactly the source: no `import "react"`, no
    // `import "vue"`, no `import "svelte"`, no `from "@hono/...`.
    expect(js).not.toMatch(/from\s+["']react["']/);
    expect(js).not.toMatch(/from\s+["']vue["']/);
    expect(js).not.toMatch(/from\s+["']svelte["']/);
    expect(js).not.toMatch(/from\s+["']@hono\//);
  });
});
