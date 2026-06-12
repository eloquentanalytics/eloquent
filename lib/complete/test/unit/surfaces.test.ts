/**
 * Task 46 — unit tests for the surfaces mount.
 *
 * Spec: lib/complete/spec/SPEC.md §9.
 *
 * These tests build a Hono app via the same `createApp(...)` factory the
 * production entrypoint uses, then mount the surfaces library through the
 * helper exported from `src/surfaces-mount.ts`. They assert the discovery
 * endpoints come up live and carry the right shape — the same endpoints
 * the agent/human web shells advertise via Discovery links.
 *
 * Fails against current main: the helper, the dep, and the mount call do
 * not yet exist.
 */

import { describe, it, expect } from "vitest";
import { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../src/server.js";
import { mountCompleteSurfaces } from "../../src/surfaces-mount.js";
import type { HandlerDeps } from "../../src/handler.js";

const BASE_URL = "https://complete.test";

function buildApp() {
  // The deps are never exercised by these tests — no /v1/* route is hit —
  // so a stub pool / logger pair is plenty. We just need an OpenAPIHono
  // shaped exactly like production so the surfaces mount sees the same
  // surface it would in prod.
  const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
  const logger = pino({ level: "silent" });
  const deps: HandlerDeps = {
    pool,
    waitBudgetMs: 1000,
    pollIntervalMs: 100,
    jobDeadlineMs: 60_000,
    logger,
  };
  const app = createApp(deps, { logger });
  mountCompleteSurfaces(app, { baseUrl: BASE_URL });
  return app;
}

describe("surfaces mount — discovery endpoints", () => {
  it("GET /llms.txt → 200, text content, mentions the service name and a pointer to /", async () => {
    const app = buildApp();
    const res = await app.request("/llms.txt");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/(text\/plain|text\/markdown)/);
    const body = await res.text();
    expect(body).toMatch(/Eloquent Complete/i);
    // llms.txt points back at the canonical base URL — the agent console
    // lives at `/` on that origin.
    expect(body).toContain(BASE_URL);
  });

  it("GET /robots.txt → 200, opens with a User-agent directive", async () => {
    const app = buildApp();
    const res = await app.request("/robots.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/User-agent:\s*\*/i);
  });

  it("GET /.well-known/agent.json → 200, JSON, has name/description/version", async () => {
    const app = buildApp();
    const res = await app.request("/.well-known/agent.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/application\/json/);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe("Eloquent Complete");
    expect(typeof body.description).toBe("string");
    expect(typeof body.version).toBe("string");
    expect((body.version as string).length).toBeGreaterThan(0);
  });

  it("GET /.well-known/agent-card.json (alias) → 200, same JSON shape as agent.json", async () => {
    // SPEC §9.3 row: `/.well-known/agent-card.json` is the documented alias
    // for the A2A card. The surfaces builtin mounts both paths against the
    // same handler — this guards against the alias being dropped silently.
    const app = buildApp();
    const canonical = await app.request("/.well-known/agent.json");
    const alias = await app.request("/.well-known/agent-card.json");
    expect(alias.status).toBe(200);
    expect(alias.headers.get("content-type") ?? "").toMatch(/application\/json/);
    const canonicalBody = (await canonical.json()) as Record<string, unknown>;
    const aliasBody = (await alias.json()) as Record<string, unknown>;
    expect(aliasBody).toEqual(canonicalBody);
  });

  it("GET /.well-known/mcp.json → 200, JSON, declares the registered tools", async () => {
    const app = buildApp();
    const res = await app.request("/.well-known/mcp.json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      serverInfo: { name: string };
      tools: Array<{ name: string }>;
    };
    expect(body.serverInfo.name).toBe("Eloquent Complete");
    const toolNames = new Set(body.tools.map((t) => t.name));
    // §8 catalog — at minimum complete_chat must be registered. The full
    // worker-side catalog is exercised by the "full catalog" test below.
    expect(toolNames.has("complete_chat")).toBe(true);
  });

  it("GET /.well-known/mcp.json declares the full §8 tool catalog", async () => {
    const app = buildApp();
    const res = await app.request("/.well-known/mcp.json");
    const body = (await res.json()) as { tools: Array<{ name: string }> };
    const toolNames = new Set(body.tools.map((t) => t.name));
    for (const name of [
      "complete_chat",
      "submit_job",
      "get_job_status",
      "get_job_result",
      "cancel_job",
      "fetch_next_job",
      "heartbeat_job",
      "deliver_job",
      "release_job",
    ]) {
      expect(toolNames.has(name), `${name} not in MCP card`).toBe(true);
    }
  });

  it("GET /.well-known/mcp/server-card.json (canonical SEP-1649 path) → 200, same JSON as mcp.json", async () => {
    // SPEC §9.3 row: `/.well-known/mcp/server-card.json` is the canonical
    // SEP-1649 path; `/.well-known/mcp.json` is the shorthand alias the
    // library also mounts. Both must serve the same MCP card document.
    const app = buildApp();
    const shorthand = await app.request("/.well-known/mcp.json");
    const canonical = await app.request("/.well-known/mcp/server-card.json");
    expect(canonical.status).toBe(200);
    expect(canonical.headers.get("content-type") ?? "").toMatch(/application\/json/);
    const shorthandBody = (await shorthand.json()) as Record<string, unknown>;
    const canonicalBody = (await canonical.json()) as Record<string, unknown>;
    expect(canonicalBody).toEqual(shorthandBody);
  });

  it("GET /.well-known/oauth-protected-resource → 200 (RFC 9728 metadata)", async () => {
    // Complete does not have Auth0 wired (its only auth is the bearer API
    // key via account), so the surfaces library's protected-resource doc
    // is served with an empty `authorization_servers` list. This is the
    // canonical "no OAuth wired" state — distinct from a 404, and what
    // the agent shell points at.
    const app = buildApp();
    const res = await app.request("/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.resource).toBe(BASE_URL);
  });

  it("GET /api/surfaces → 200, JSON, lists the surface catalog", async () => {
    const app = buildApp();
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/application\/json/);
    const body = (await res.json()) as Array<{ pattern_id: string }>;
    expect(Array.isArray(body)).toBe(true);
    const ids = new Set(body.map((s) => s.pattern_id));
    // The library's stock discovery surfaces must be present.
    expect(ids.has("llms_txt")).toBe(true);
    expect(ids.has("robots_txt")).toBe(true);
    expect(ids.has("a2a_agent_card")).toBe(true);
    expect(ids.has("mcp_server_card")).toBe(true);
  });

  it("GET /api/openapi → 200, OpenAPI 3 doc enumerating the chat-completion and jobs paths", async () => {
    const app = buildApp();
    const res = await app.request("/api/openapi");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(body.openapi).toMatch(/^3\./);
    expect(body.paths).toBeDefined();
    // The complete-specific routes have to surface through `/api/openapi`
    // so an agent can discover them from one document. /v1/jobs/* paths
    // collapse to /v1/jobs in the paths map.
    const paths = Object.keys(body.paths);
    expect(paths).toContain("/v1/chat/completions");
    expect(paths.some((p) => p.startsWith("/v1/jobs"))).toBe(true);
  });
});
