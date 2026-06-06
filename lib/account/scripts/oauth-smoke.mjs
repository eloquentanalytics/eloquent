#!/usr/bin/env node
/**
 * Silent OAuth smoke test. Loads the storage state captured by
 * `scripts/oauth-setup.mjs`, opens a fresh (default: headless) browser with
 * that state, drives the human dashboard at /app/, the agent console at /,
 * and a /api/specialists/<id> call — and asserts each one lands at the
 * expected place without a manual sign-in.
 *
 *   node scripts/oauth-smoke.mjs
 *   HEADED=1 node scripts/oauth-smoke.mjs       # show the browser
 *
 * Exit 0 on success, non-zero on any failure with a single-line summary so
 * the script slots into a CI matrix.
 */

import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ACCOUNT_BASE = process.env.ACCOUNT_BASE_URL ?? "http://localhost:3300";
const STATE_LABEL =
  process.env.STATE_LABEL ?? new URL(ACCOUNT_BASE).hostname.replace(/[^a-z0-9]/gi, "-");
const STATE_PATH = resolve(HERE, "..", ".auth", `storage-state.${STATE_LABEL}.json`);
const HEADED = process.env.HEADED === "1";

if (!existsSync(STATE_PATH)) {
  // Back-compat: try the legacy un-labeled path before failing.
  const legacy = resolve(HERE, "..", ".auth", "storage-state.json");
  if (existsSync(legacy) && STATE_LABEL === "localhost") {
    console.warn(`Using legacy state at ${legacy} (please re-run oauth:setup to migrate)`);
  } else {
    console.error(
      `No storage state at ${STATE_PATH}. Run: ACCOUNT_BASE_URL=${ACCOUNT_BASE} node scripts/oauth-setup.mjs`,
    );
    process.exit(2);
  }
}

let failed = 0;
function check(name, ok, detail = "") {
  const tag = ok ? "PASS" : "FAIL";
  console.log(`${tag}  ${name}${detail ? ` -- ${detail}` : ""}`);
  if (!ok) failed += 1;
}

const browser = await chromium.launch({ headless: !HEADED });
const context = await browser.newContext({ storageState: STATE_PATH });
const page = await context.newPage();

try {
  // 1. /app/ should serve the human dashboard directly without bouncing to Auth0.
  await page.goto(`${ACCOUNT_BASE}/app/`, { waitUntil: "networkidle" });
  check(
    "GET /app/ stays on account host",
    page.url().startsWith(`${ACCOUNT_BASE}/app/`),
    `final url=${page.url()}`,
  );
  const h1 = await page.locator("h1").first().textContent();
  check(
    "/app/ renders the dashboard h1",
    /account overview|account/i.test(h1 ?? ""),
    `h1=${(h1 ?? "").trim()}`,
  );

  // 2. /api/auth/me should return 200 + JSON with specialistId, email.
  const meResp = await page.request.get(`${ACCOUNT_BASE}/api/auth/me`);
  check("/api/auth/me returns 200", meResp.status() === 200, `status=${meResp.status()}`);
  let me = {};
  try { me = await meResp.json(); } catch {}
  check(
    "/api/auth/me payload has specialistId + email",
    typeof me.specialistId === "string" && typeof me.email === "string",
    JSON.stringify(me).slice(0, 120),
  );

  // 3. /api/specialists/<id> should succeed with the session cookie alone
  //    (this is the path that USED to 401 before the auth-middleware fix).
  if (typeof me.specialistId === "string") {
    const spResp = await page.request.get(
      `${ACCOUNT_BASE}/api/specialists/${encodeURIComponent(me.specialistId)}`,
    );
    check(
      "/api/specialists/<id> with session cookie returns 200",
      spResp.status() === 200,
      `status=${spResp.status()}`,
    );
  }

  // 4. / (agent shell) should also serve without bouncing.
  await page.goto(`${ACCOUNT_BASE}/`, { waitUntil: "networkidle" });
  check(
    "GET / stays on account host",
    page.url().startsWith(`${ACCOUNT_BASE}/`),
    `final url=${page.url()}`,
  );
} finally {
  await browser.close();
}

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log(`\nAll checks passed.`);
process.exit(0);
