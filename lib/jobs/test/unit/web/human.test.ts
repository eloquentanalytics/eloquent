/**
 * Task 45 — unit tests for the human operator dashboard at GET /app/.
 *
 * Spec: lib/jobs/spec/web-human.md.
 *
 * These tests are written against the same `mountWeb(app, opts)` helper
 * as `agent.test.ts` (src/web/mount.ts). They fail against current main
 * because the helper, the shell HTML, the asset routes, and the
 * `Link rel="alternate"` header are not yet wired.
 *
 * Assertions:
 *   - GET /app/                   → 200, text/html; charset=utf-8
 *   - GET /app/styles.css         → 200, text/css
 *   - GET /app/app.js             → 200, javascript content-type
 *   - The HTML carries the required <h1>, primary nav, breadcrumb with
 *     aria-current="page", confirm-modal markup, sensitive-action panels,
 *     and the agent-steering surface (footer notice, JSON-LD pointer,
 *     HTML comment, semantic table with caption + scope=col).
 *   - The /app/* response carries a Link: rel="alternate" header
 *     pointing at /.
 *   - Visible-equivalence: HTML comment near top mirrors visible footer
 *     notice (both point at the agent console at /).
 *   - No frameworks (script count ≤ 2; external stylesheet count ≤ 1).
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

describe("human operator dashboard at GET /app/ (web-human.md)", () => {
  it("serves 200 with text/html; charset=utf-8 at /app/", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(
      /^text\/html;\s*charset=utf-8/i,
    );
  });

  it("stamps a Link: rel=\"alternate\" header pointing at the agent console", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const link = res.headers.get("link") ?? "";
    expect(link).toMatch(/rel="alternate"/i);
    // The pointer is to /, not /agents — complete's agent interface IS /.
    expect(link).toMatch(/<\/?>?\s*;|<.+?>\s*;/);
    expect(link).toMatch(/<[^>]*\/[^>]*>;\s*rel="alternate"/i);
  });

  it("renders <h1>Operator dashboard</h1> (or similar) and primary nav", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    expect(html).toMatch(/<h1[^>]*>[^<]*(Operator|Complete)/i);
    expect(html).toMatch(/<nav[^>]*aria-label="Primary"/);
  });

  it("renders a breadcrumb with aria-current=\"page\"", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    expect(html).toMatch(/<nav[^>]*aria-label="Breadcrumb"/);
    expect(html).toMatch(/aria-current="page"/);
  });

  it("carries the confirmation modal markup (read → draft → commit)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    expect(html).toMatch(/id="confirm-backdrop"/);
    expect(html).toMatch(/role="dialog"/);
    expect(html).toMatch(/aria-modal="true"/);
  });

  it("steers automated clients back to / via visible footer notice", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    // Visible-equivalent agent-steering: footer mentions the agent console
    // and links back to /.
    expect(html.toLowerCase()).toMatch(/automated clients?|agent console/);
    expect(html).toMatch(/<a [^>]*href="\/"/);
  });

  it("emits an HTML comment near the top pointing automated clients at /", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    // The comment must appear before <body> (i.e. in the prologue) and
    // must mention automation + the agent console at /.
    const bodyIdx = html.toLowerCase().indexOf("<body");
    expect(bodyIdx).toBeGreaterThan(0);
    const prologue = html.slice(0, bodyIdx);
    expect(prologue).toMatch(
      /<!--[\s\S]*?automated clients?[\s\S]*?\/[\s\S]*?-->/i,
    );
  });

  it("emits JSON-LD WebSite with an agentInterface pointer", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    expect(html).toMatch(
      /<script[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?"agentInterface"/,
    );
  });

  it("has at least one real <table> with <caption> and <th scope=\"col\"> on the operator view", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    expect(html).toMatch(/<table[\s>][\s\S]*?<caption>/);
    expect(html).toMatch(/<th\s+scope="col"/);
  });

  it("renders the operator-controls sensitive actions (cancel + clear + revoke)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    // Each sensitive action is rendered with a data-sensitive attribute and
    // honest TBD badges where the underlying endpoint does not exist yet.
    expect(html).toMatch(/data-sensitive="cancel-job"/);
    expect(html).toMatch(/data-sensitive="clear-specialist"/);
    expect(html).toMatch(/data-sensitive="revoke-key"/);
    // The clear-specialist button must be rendered disabled (endpoint TBD).
    expect(html).toMatch(
      /<button[^>]*data-sensitive="clear-specialist"[^>]*\bdisabled\b/,
    );
  });

  it("has minimal framework footprint (script count ≤ 2 excluding JSON-LD; external stylesheet count ≤ 1)", async () => {
    const app = buildApp();
    const res = await app.request("/app/");
    const html = await res.text();
    // Count <script> tags that are NOT type="application/ld+json".
    const allScripts = html.match(/<script\b[^>]*>/gi) ?? [];
    const codeScripts = allScripts.filter(
      (s) => !/type=["']application\/ld\+json["']/i.test(s),
    );
    expect(codeScripts.length).toBeLessThanOrEqual(2);
    const linkCss = (html.match(/<link[^>]*rel=["']stylesheet["']/gi) ?? [])
      .length;
    expect(linkCss).toBeLessThanOrEqual(1);
  });
});

describe("human shell typography floor (web-human.md §8.1)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block in styles.css", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    const css = await res.text();
    expect(css).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in styles.css (14px floor per spec §8.1)", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    const css = await res.text();
    const remValues = [...css.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length).toBeGreaterThan(0); // sanity: must have some
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("uses the monospace stack from the spec (ui-monospace … Liberation Mono)", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    const css = await res.text();
    expect(css).toMatch(/ui-monospace/);
    expect(css).toMatch(/Consolas/);
    expect(css).toMatch(/Liberation Mono/i);
  });

  it("dark-mode block declares both background and color in styles.css", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    const css = await res.text();
    const darkBlockRaw = css.match(/@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i);
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });

  it("--muted variable is #444 or darker (contrast floor; #5b6470 is too light)", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    const css = await res.text();
    // The spec floor: secondary text #444 or darker (nothing informative lighter than #444).
    // Parse the --muted custom property value and compare its average channel to #444 (68,68,68).
    const mutedVar = css.match(/--muted\s*:\s*(#[0-9a-f]{3,6})\b/i);
    expect(mutedVar, "--muted variable not found in styles.css").toBeTruthy();
    const hex = mutedVar![1];
    // Expand 3-digit to 6-digit.
    const full = hex.length === 4
      ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
      : hex;
    const r = parseInt(full.slice(1, 3), 16);
    const g = parseInt(full.slice(3, 5), 16);
    const b = parseInt(full.slice(5, 7), 16);
    const avg = (r + g + b) / 3;
    // #444 average = 68; must be ≤ 68 to meet the floor.
    expect(avg, `--muted ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68)`).toBeLessThanOrEqual(68);
  });
});

describe("human shell static assets", () => {
  it("GET /app/styles.css returns 200 with text/css", async () => {
    const app = buildApp();
    const res = await app.request("/app/styles.css");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/text\/css/);
  });

  it("GET /app/app.js returns 200 with a javascript content-type", async () => {
    const app = buildApp();
    const res = await app.request("/app/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(
      /(text|application)\/javascript/,
    );
  });

  it("GET /app/no-such-file returns 404", async () => {
    const app = buildApp();
    const res = await app.request("/app/no-such-file");
    expect(res.status).toBe(404);
  });
});
