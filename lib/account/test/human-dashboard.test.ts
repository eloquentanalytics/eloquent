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

  it("GET /app/no-such-file returns 404", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/no-such-file");
    expect(res.status).toBe(404);
  });
});
