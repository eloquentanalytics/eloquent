#!/usr/bin/env node
/**
 * Site smoke test for surfaces.eloquentanalytics.com. No OAuth — the surfaces
 * site is public. Verifies the agent console at /, the human shell at /app/,
 * the catalog JSON at /api/surfaces, and the OpenAPI doc at /api/openapi.
 *
 *   node lib/surfaces/scripts/site-smoke.mjs
 *   BASE_URL=http://localhost:3000 node lib/surfaces/scripts/site-smoke.mjs
 *
 * Exit 0 on success, non-zero on any failure.
 */

const BASE =
  process.env.BASE_URL ?? "https://surfaces.eloquentanalytics.com";

let failed = 0;
let passed = 0;

function check(name, ok, detail = "") {
  const tag = ok ? "PASS" : "FAIL";
  console.log(`${tag}  ${name}${detail ? ` -- ${detail}` : ""}`);
  if (ok) passed += 1;
  else failed += 1;
}

async function smoke() {
  // 1. Agent console at GET /
  {
    const res = await fetch(`${BASE}/`);
    check("GET / status 200", res.status === 200, `status=${res.status}`);
    const ct = res.headers.get("content-type") ?? "";
    check("GET / content-type is html", ct.includes("text/html"));
    const body = await res.text();
    check("GET / body contains <html", body.includes("<html"));
    check("GET / body contains agent link to /app", body.includes("/app"));
  }

  // 2. Human shell at GET /app/
  {
    const res = await fetch(`${BASE}/app/`);
    check("GET /app/ status 200", res.status === 200, `status=${res.status}`);
    const ct = res.headers.get("content-type") ?? "";
    check("GET /app/ content-type is html", ct.includes("text/html"));
    const body = await res.text();
    check("GET /app/ body contains <html", body.includes("<html"));
  }

  // 3. GET /app redirects to /app/
  {
    const res = await fetch(`${BASE}/app`, { redirect: "manual" });
    check(
      "GET /app redirects to /app/",
      res.status >= 300 && res.status < 400,
      `status=${res.status}`,
    );
  }

  // 4. Surface catalog JSON at /api/surfaces
  {
    const res = await fetch(`${BASE}/api/surfaces`);
    check(
      "GET /api/surfaces status 200",
      res.status === 200,
      `status=${res.status}`,
    );
    const ct = res.headers.get("content-type") ?? "";
    check("GET /api/surfaces is JSON", ct.includes("application/json"));
    const data = await res.json();
    check(
      "GET /api/surfaces returns an array",
      Array.isArray(data) && data.length > 0,
      `length=${Array.isArray(data) ? data.length : "not array"}`,
    );
  }

  // 5. OpenAPI document at /api/openapi
  {
    const res = await fetch(`${BASE}/api/openapi`);
    check(
      "GET /api/openapi status 200",
      res.status === 200,
      `status=${res.status}`,
    );
    const ct = res.headers.get("content-type") ?? "";
    check("GET /api/openapi is JSON", ct.includes("application/json"));
    const doc = await res.json();
    check(
      "GET /api/openapi has openapi field",
      typeof doc.openapi === "string" && doc.openapi.startsWith("3."),
      `openapi=${doc.openapi}`,
    );
  }

  // 6. Robots.txt
  {
    const res = await fetch(`${BASE}/robots.txt`);
    check("GET /robots.txt status 200", res.status === 200);
    const body = await res.text();
    check("GET /robots.txt contains Sitemap", body.includes("Sitemap:"));
  }

  // 7. MCP server card
  {
    const res = await fetch(`${BASE}/.well-known/mcp.json`);
    check("GET /.well-known/mcp.json status 200", res.status === 200);
    const card = await res.json();
    check(
      "MCP card has tools array",
      Array.isArray(card.tools) && card.tools.length > 0,
    );
  }

  // 8. Tool invocation: list_surfaces
  {
    const res = await fetch(`${BASE}/api/tools/list_surfaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    check(
      "POST /api/tools/list_surfaces status 200",
      res.status === 200,
      `status=${res.status}`,
    );
    const data = await res.json();
    check(
      "list_surfaces returns surfaces",
      Array.isArray(data) && data.length > 0,
    );
  }

  // 9. llms.txt
  {
    const res = await fetch(`${BASE}/llms.txt`);
    check("GET /llms.txt status 200", res.status === 200);
  }

  // Summary
  console.log(`\n${passed} passed, ${failed} failed (${BASE})`);
}

try {
  await smoke();
} catch (err) {
  console.error("FATAL:", err.message);
  failed += 1;
}

process.exit(failed > 0 ? 1 : 0);
