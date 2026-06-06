/**
 * Task 15 — web-routing.test.ts
 *
 * Verifies that the path-split routing model in SPEC §13.2 holds:
 *   GET /              -> agent console HTML (no UA forking)
 *   GET /app/          -> human dashboard HTML
 *   GET /health        -> public JSON health
 *   discovery paths    -> public (no auth, no UA forking)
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

describe("web routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GET / with curl UA + valid Bearer serves the agent console", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: {
        "User-Agent": CURL_UA,
        Authorization: `Bearer ${VALID_BEARER}`,
      },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Agent Console");
    expect(body).toContain("<h1>Eloquent Account &mdash; Agent Console</h1>".replace("&mdash;", "—"));
  });

  it("GET / with browser UA + valid Bearer serves the SAME agent HTML (no UA forking)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/", {
      headers: {
        "User-Agent": BROWSER_UA,
        Authorization: `Bearer ${VALID_BEARER}`,
      },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Agent Console");
  });

  it("GET /app/ with valid Bearer serves the human dashboard HTML", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/", {
      headers: {
        "User-Agent": BROWSER_UA,
        Authorization: `Bearer ${VALID_BEARER}`,
      },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Account overview");
  });

  it("GET /health returns 200 JSON without auth", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("account");
  });

  it("discovery: GET /robots.txt is public (no auth required)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/robots.txt");
    expect(res.status).toBe(200);
  });

  it("discovery: GET /llms.txt is public", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/llms.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body.length).toBeGreaterThan(0);
  });

  it("discovery: GET /.well-known/agent.json is public", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/.well-known/agent.json");
    expect(res.status).toBe(200);
  });

  it("discovery: GET /.well-known/mcp.json is public", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/.well-known/mcp.json");
    expect(res.status).toBe(200);
  });

  it("discovery: GET /.well-known/mcp/server-card.json is public", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/.well-known/mcp/server-card.json");
    expect(res.status).toBe(200);
  });

  it("discovery: GET /api/surfaces is public", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
  });
});
