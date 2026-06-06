/**
 * Task 20 — surfaces-web.test.ts
 *
 * Verifies the surfaces-layer integration with the account service:
 *   - The agent distribution HTML served at `/` references `/app` (the
 *     configured `humanAppPath`) rather than `/?view=human`.
 *   - `/llms.txt` reflects the account ServiceProfile (`coreClaim`/`tagline`).
 *   - `/` returns byte-identical bodies for curl vs. browser UA — no UA
 *     forking creeps back in.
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
  CURL_UA,
  BROWSER_UA,
} from "./_setup.js";

describe("surfaces × account web", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("the agent dist served at / contains a footer link to /app", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: {
        "User-Agent": BROWSER_UA,
        Authorization: `Bearer ${VALID_BEARER}`,
      },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    // The agent dist's footer / nav both link to `/app`.
    expect(html).toMatch(/href="\/app"/);
    // No `/?view=human` link should sneak back in.
    expect(html).not.toContain("/?view=human");
  });

  it("/llms.txt is public and reflects the account ServiceProfile", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/llms.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Eloquent Account");
    // coreClaim from web/profile.ts:
    expect(body).toMatch(
      /Manage Eloquent identity, API keys, prepaid credits, and metered usage\.|Identity, API-key issuance/,
    );
  });

  it("GET / returns the same body for curl UA and browser UA (no UA forking)", async () => {
    const app = buildApp();
    const headers = (ua: string) => ({
      "User-Agent": ua,
      Authorization: `Bearer ${VALID_BEARER}`,
    });
    const r1 = await fetchApp(app, "/", { headers: headers(CURL_UA) });
    const r2 = await fetchApp(app, "/", { headers: headers(BROWSER_UA) });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = await r1.text();
    const b2 = await r2.text();
    expect(b1).toBe(b2);
  });
});
