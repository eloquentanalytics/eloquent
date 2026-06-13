/**
 * Task 18 — agent-console.test.ts
 *
 * Content assertions on the agent console HTML. Verifies the page surfaces
 * everything the agent spec requires:
 *   - heading "Eloquent Account — Agent Console"
 *   - "Sign in with Auth0" link back to /api/auth/login?returnTo=/
 *   - <details> block labeled with the API key automation form
 *   - read-only toggle checkbox (id="readonly-toggle")
 *   - link to /app
 *   - discovery endpoint links including /.well-known/mcp.json
 *
 * This test is content-only: server-side enforcement of writes is covered by
 * the auth gate + API bearer middleware tests, not here.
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

import {
  buildApp,
  fetchApp,
  VALID_BEARER,
  bake,
  TEST_SESSION,
  cookieHeader,
} from "./_setup.js";

async function fetchAgentHtml(): Promise<string> {
  const app = buildApp();
  const res = await fetchApp(app, "/", {
    headers: { Authorization: `Bearer ${VALID_BEARER}` },
  });
  expect(res.status).toBe(200);
  return res.text();
}

describe("agent console (web/agent/index.html)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the canonical agent console heading", async () => {
    const html = await fetchAgentHtml();
    // The literal em-dash in the dist HTML.
    expect(html).toContain("Eloquent Account — Agent Console");
    expect(html).toMatch(/<h1>[^<]*Agent Console[^<]*<\/h1>/);
  });

  it("links 'Sign in with Auth0' to /api/auth/login?returnTo=/", async () => {
    const html = await fetchAgentHtml();
    expect(html).toContain('href="/api/auth/login?returnTo=/"');
    expect(html).toContain("Sign in with Auth0");
  });

  it("contains a <details> automation-key block", async () => {
    const html = await fetchAgentHtml();
    expect(html).toMatch(/<details>[\s\S]*API key[\s\S]*<\/details>/);
    expect(html).toMatch(/eqk-/);
  });

  it("includes the readonly toggle checkbox", async () => {
    const html = await fetchAgentHtml();
    expect(html).toContain('id="readonly-toggle"');
    expect(html).toMatch(/Read-only mode/i);
  });

  it("links to the human dashboard at /app", async () => {
    const html = await fetchAgentHtml();
    // The HTML has both an in-nav `/app` link and a footer one — at least one.
    expect(html).toMatch(/href="\/app"/);
  });

  it("includes discovery links including /.well-known/mcp.json", async () => {
    const html = await fetchAgentHtml();
    expect(html).toContain('href="/.well-known/mcp.json"');
    expect(html).toContain('href="/.well-known/agent.json"');
    expect(html).toContain('href="/llms.txt"');
    expect(html).toContain('href="/api/openapi"');
  });

  it("serves the same HTML when authenticated via session cookie instead of Bearer", async () => {
    const app = buildApp();
    const sealed = await bake(TEST_SESSION);
    const res = await fetchApp(app, "/", {
      headers: { Cookie: cookieHeader({ eq_account_session: sealed }) },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Agent Console");
    expect(body).toContain('id="readonly-toggle"');
  });
});

describe("agent console typography floor (web-agent.md §6)", () => {
  it("ships an explicit @media (prefers-color-scheme: dark) block — never relies on UA auto-inversion", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    expect(html).toMatch(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/);
  });

  it("declares no font-size below 0.875rem in the inline <style> block (14px floor)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    const remValues = [...styleBlock.matchAll(/font-size\s*:\s*([\d.]+)rem/gi)].map(
      (m) => parseFloat(m[1]),
    );
    expect(remValues.length).toBeGreaterThan(0);
    for (const val of remValues) {
      expect(val, `font-size ${val}rem is below 0.875rem floor`).toBeGreaterThanOrEqual(0.875);
    }
  });

  it("uses the full monospace font stack declared in spec §6 (ui-monospace … Courier New … monospace)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
    const styleBlock = styleMatch![1];
    expect(styleBlock).toMatch(/ui-monospace/);
    expect(styleBlock).toMatch(/SFMono-Regular/i);
    expect(styleBlock).toMatch(/Menlo/i);
  });

  it("does not use #555 for .muted or .consequence — contrast floor requires #444 or darker", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    expect(styleMatch).toBeTruthy();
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

  it("dark-mode block declares both a background and a color (not just one)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    const html = await res.text();
    const darkBlockRaw = html.match(/@media[^{]*prefers-color-scheme[^{]*:\s*dark[^{]*\{([\s\S]*)/i);
    expect(darkBlockRaw).toBeTruthy();
    const afterDark = darkBlockRaw![1];
    expect(afterDark).toMatch(/background/i);
    expect(afterDark).toMatch(/\bcolor\s*:/i);
  });
});
