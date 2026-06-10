#!/usr/bin/env node
/**
 * Production smoke test for models.eloquentanalytics.com.
 *
 * Verifies health, public discovery endpoints (served by eloquentsurfaces),
 * OAuth web-shell gating, API auth enforcement, and an authenticated
 * round-trip with the master key.
 *
 *   MODELS_API_KEY=ep_k_... node lib/models/scripts/smoke.mjs
 *   MODELS_BASE_URL=http://localhost:3000 MODELS_API_KEY=... node lib/models/scripts/smoke.mjs
 *
 * Exit 0 on success, non-zero on any failure.
 */

const BASE = (
  process.env.MODELS_BASE_URL ?? "https://models.eloquentanalytics.com"
).replace(/\/$/, "");

const API_KEY = process.env.MODELS_API_KEY ?? "";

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
      '/health body has service:"models"',
      body.service === "models",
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

  // /api/surfaces sits behind the /api/* bearer middleware, so it
  // requires auth. Test with key when available, otherwise confirm 401.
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
    const res = await fetch(`${BASE}/api/models`);
    check(
      "GET /api/models without bearer returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  {
    const res = await fetch(`${BASE}/api/models`, {
      headers: { Authorization: "Bearer invalid-token-xxx" },
    });
    check(
      "GET /api/models with invalid bearer returns 401",
      res.status === 401,
      `status=${res.status}`,
    );
  }

  // ---------------------------------------------------------------
  // 5. API round-trip with master key
  // ---------------------------------------------------------------
  if (!API_KEY) {
    console.log("SKIP  GET /api/models with master key -- MODELS_API_KEY not set");
    console.log("SKIP  GET /api/presets with master key -- MODELS_API_KEY not set");
  } else {
    // Model catalog
    {
      const res = await fetch(`${BASE}/api/models`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      });
      check(
        "GET /api/models with master key returns 200",
        res.status === 200,
        `status=${res.status}`,
      );
      if (res.status === 200) {
        const body = await res.json();
        check(
          "GET /api/models returns models array",
          Array.isArray(body.models),
          `count=${Array.isArray(body.models) ? body.models.length : "not array"}`,
        );
        check(
          "GET /api/models returns count field",
          typeof body.count === "number",
          `count=${body.count}`,
        );
      }
    }

    // Presets
    {
      const res = await fetch(`${BASE}/api/presets`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      });
      check(
        "GET /api/presets with master key returns 200",
        res.status === 200,
        `status=${res.status}`,
      );
      if (res.status === 200) {
        const body = await res.json();
        check(
          "GET /api/presets returns groups object",
          typeof body.groups === "object" && body.groups !== null,
          `groupCount=${Object.keys(body.groups ?? {}).length}`,
        );
        check(
          "GET /api/presets has 'fast' preset",
          body.groups?.fast != null,
        );
      }
    }

    // Single preset resolution
    {
      const res = await fetch(`${BASE}/api/presets/strong`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      });
      check(
        "GET /api/presets/strong returns 200",
        res.status === 200,
        `status=${res.status}`,
      );
      if (res.status === 200) {
        const body = await res.json();
        check(
          "GET /api/presets/strong has models array",
          Array.isArray(body.models),
          `modelCount=${body.model_count}`,
        );
      }
    }

    // Workers list (requires owner, master key should work)
    {
      const res = await fetch(`${BASE}/api/workers`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      });
      check(
        "GET /api/workers with master key returns 200",
        res.status === 200,
        `status=${res.status}`,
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
