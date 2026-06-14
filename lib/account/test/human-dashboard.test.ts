/**
 * Task 19 — human-dashboard.test.ts
 *
 * Content assertions on the human dashboard HTML at /app/, plus that the
 * static-asset mount correctly resolves /app/styles.css and /app/app.js and
 * 404s missing files. These cover the human-page surface side of SPEC §13.2.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token === "string" && token.startsWith("eqk-valid-")) {
      return { specialistId: "spec-id-1", email: "u@e.co" };
    }
    return null;
  }),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: { id: "spec-id-1", email: "u@e.co" },
    isNew: false,
  })),
}));

import { buildApp, fetchApp, VALID_BEARER } from "./_setup.js";

describe("human dashboard (web/human/index.html)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders 'Account overview' h1 at /app/", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1>Account overview</h1>");
  });

  it("steers automation back to the agent interface", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    // The visible footer / safety notices in web/human/index.html steer
    // automation toward `/`. We accept either phrasing.
    expect(html).toMatch(/agent interface|automation.*\/|<a href="\/">/i);
    expect(html).toContain('<a href="/">');
  });

  it("includes the confirmation modal markup (draft-then-commit)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    expect(html).toContain('id="confirm-backdrop"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
  });

  it("GET /app/styles.css returns 200 with text/css content-type", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/text\/css/);
  });

  it("GET /app/app.js returns 200 with javascript content-type", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/app.js");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/(text|application)\/javascript/);
  });

  it("GET /app/no-such-file.png returns 404 (unknown static asset with extension)", async () => {
    // Files with an extension that don't exist still 404 — the SPA fallback
    // only fires for extensionless paths (client-side routes). An unknown
    // asset like /app/no-such-file.png should never silently return HTML.
    const app = buildApp();
    const res = await fetchApp(app, "/app/no-such-file.png");
    expect(res.status).toBe(404);
  });
});

describe("human dashboard typography floor (web-human.md §8)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block in styles.css", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    const css = await res.text();
    expect(css).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in styles.css (14px floor)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    const css = await res.text();
    const remValues = [...css.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length).toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("--muted variable is #444 or darker (contrast floor; current #5b6470 is too light)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    const css = await res.text();
    const mutedVar = css.match(/--muted\s*:\s*(#[0-9a-f]{3,6})\b/i);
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
    // #444 average channel = 68; must be ≤ 68 to meet the floor.
    expect(
      avg,
      `--muted ${hex} (avg channel ${avg.toFixed(1)}) is lighter than #444 (avg 68)`,
    ).toBeLessThanOrEqual(68);
  });

  it("dark-mode block declares both background and color in styles.css", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    const css = await res.text();
    const darkBlockRaw = css.match(
      /@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i,
    );
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });
});
