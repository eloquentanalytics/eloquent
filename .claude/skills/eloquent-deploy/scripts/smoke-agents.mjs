#!/usr/bin/env node
/**
 * Production smoke test for agents.eloquentanalytics.com.
 *
 * Verifies health, public discovery endpoints (served by eloquentsurfaces),
 * OAuth web-shell gating, API auth enforcement, and an authenticated
 * round-trip with the master key.
 *
 *   AGENTS_API_KEY=ep_k_... node lib/agents/scripts/smoke.mjs
 *   AGENTS_BASE_URL=http://localhost:3400 AGENTS_API_KEY=... node lib/agents/scripts/smoke.mjs
 *
 * Exit 0 on success, non-zero on any failure.
 */

const BASE = (
  process.env.AGENTS_BASE_URL ?? "https://agents.eloquentanalytics.com"
).replace(/\/$/, "");

const API_KEY = process.env.AGENTS_API_KEY ?? "";

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  const tag = ok ? "PASS" : "FAIL";
  console.log(`${tag}  ${name}${detail ? ` -- ${detail}` : ""}`);
  if (ok) passed += 1;
  else failed += 1;
}

async function smoke() {
  // ---------------------------------------------------------------
  // 1. Health endpoint
  // ---------------------------------------------------------------
  {
    const res = await fetch(`${BASE}/health`);
    check("GET /health status 200", res.status === 200, `status=${res.status}`);
    const body = await res.json();
    check(
      '/health body has status:"ok"',
      body.status === "ok",
      `status=${body.status}`,
    );
    check(
      '/health body has service:"agents"',
      body.service === "agents",
      `service=${body.service}`,
    );
    check('/health body has db:"ok"', body.db === "ok", `db=${body.db}`);
  }

  // ---------------------------------------------------------------
  // 2. Discovery endpoints (public, served by eloquentsurfaces)
  // ---------------------------------------------------------------
  {
    const res = await fetch(`${BASE}/robots.txt`);
    check("GET /robots.txt status 200", res.status === 200, `status=${res.status}`);
    const body = await res.text();
    check("GET /robots.txt contains Sitemap", body.includes("Sitemap:"));
  }

  {
    const res = await fetch(`${BASE}/llms.txt`);
    check("GET /llms.txt status 200", res.status === 200, `status=${res.status}`);
  }

  {
    const res = await fetch(`${BASE}/.well-known/agent.json`);
    check(
      "GET /.well-known/agent.json status 200",
      res.status === 200,
      `status=${res.status}`,
    );
    if (res.status === 200) {
      const card = await res.json();
      check(
        "A2A agent card has name field",
        typeof card.name === "string" && card.name.length > 0,
        `name=${card.name}`,
      );
    }
  }

  // /api/surfaces sits behind the /api/* bearer middleware on the agents
  // service, so it requires auth — unlike the surfaces service where it is
  // public. Test with key when available, otherwise confirm 401.
  if (API_KEY) {
    const res = await fetch(`${BASE}/api/surfaces`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    check(
      "GET /api/surfaces (authed) status 200",
      res.status === 200,
      `status=${res.status}`,
    );
    if (res.status === 200) {
      const ct = res.headers.get("content-type") ?? "";
      check("GET /api/surfaces is JSON", ct.includes("application/json"));
    }
  } else {
    const res = await fetch(`${BASE}/api/surfaces`);
    check(
      "GET /api/surfaces without auth returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  // ---------------------------------------------------------------
  // 3. OAuth gate on web shells (unauthenticated => 302)
  // ---------------------------------------------------------------
  {
    const res = await fetch(`${BASE}/`, { redirect: "manual" });
    check(
      "GET / without auth returns 302",
      res.status === 302,
      `status=${res.status}`,
    );
    const location = res.headers.get("location") ?? "";
    check(
      "GET / redirect points to /api/auth/login",
      location.includes("/api/auth/login"),
      `location=${location}`,
    );
  }

  {
    const res = await fetch(`${BASE}/app/`, { redirect: "manual" });
    check(
      "GET /app/ without auth returns 302",
      res.status === 302,
      `status=${res.status}`,
    );
    const location = res.headers.get("location") ?? "";
    check(
      "GET /app/ redirect points to /api/auth/login",
      location.includes("/api/auth/login"),
      `location=${location}`,
    );
  }

  // ---------------------------------------------------------------
  // 4. API auth enforcement
  // ---------------------------------------------------------------
  {
    const res = await fetch(`${BASE}/api/agents`);
    check(
      "GET /api/agents without bearer returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  {
    const res = await fetch(`${BASE}/api/agents`, {
      headers: { Authorization: "Bearer invalid-token-xxx" },
    });
    check(
      "GET /api/agents with invalid bearer returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  // ---------------------------------------------------------------
  // 5. API round-trip with master key
  // ---------------------------------------------------------------
  if (!API_KEY) {
    console.log("SKIP  GET /api/agents with master key -- AGENTS_API_KEY not set");
  } else {
    const res = await fetch(`${BASE}/api/agents`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    check(
      "GET /api/agents with master key returns 200",
      res.status === 200,
      `status=${res.status}`,
    );
    if (res.status === 200) {
      const body = await res.json();
      check(
        "GET /api/agents returns definitions array",
        Array.isArray(body.definitions),
        `count=${Array.isArray(body.definitions) ? body.definitions.length : "not array"}`,
      );
    }
  }

  // ---------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------
  console.log(`\n${passed} passed, ${failed} failed (${BASE})`);
}

try {
  await smoke();
} catch (err) {
  console.error("FATAL:", err.message);
  failed += 1;
}

process.exit(failed > 0 ? 1 : 0);
