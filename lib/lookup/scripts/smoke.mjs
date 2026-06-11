#!/usr/bin/env node
/**
 * Production smoke test for lookup.eloquentanalytics.com.
 *
 * Verifies health and an authenticated round-trip with the master key.
 *
 *   ELOQUENT_API_KEY=ep_k_... node lib/lookup/scripts/smoke.mjs
 *   BASE_URL=http://localhost:3000 ELOQUENT_API_KEY=... node lib/lookup/scripts/smoke.mjs
 *
 * Exit 0 on success, non-zero on any failure.
 */

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const API_KEY = process.env.ELOQUENT_API_KEY ?? "";

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  const tag = ok ? "PASS" : "FAIL";
  console.log(`${tag}  ${name}${detail ? ` -- ${detail}` : ""}`);
  if (ok) passed += 1;
  else failed += 1;
}

async function smoke() {
  // Health endpoint
  {
    const res = await fetch(`${BASE}/health`);
    check("GET /health status 200", res.status === 200, `status=${res.status}`);
    if (res.status === 200) {
      const body = await res.json();
      check(
        '/health body has status:"ok"',
        body.status === "ok",
        `status=${body.status}`,
      );
      check(
        '/health body has service:"lookup"',
        body.service === "lookup",
        `service=${body.service}`,
      );
    }
  }

  // API auth enforcement
  {
    const res = await fetch(`${BASE}/api/lookup`);
    check(
      "GET /api/lookup without bearer returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  // Authenticated round-trip
  if (!API_KEY) {
    console.log("SKIP  GET /api/lookup with master key -- ELOQUENT_API_KEY not set");
  } else {
    const res = await fetch(`${BASE}/api/lookup`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    check(
      "GET /api/lookup with master key returns non-401",
      res.status !== 401,
      `status=${res.status}`,
    );
    if (res.status === 200) {
      const body = await res.json();
      check(
        "GET /api/lookup returns keys array",
        Array.isArray(body.keys),
        `keysType=${Array.isArray(body.keys) ? "array" : typeof body.keys}`,
      );
    }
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
