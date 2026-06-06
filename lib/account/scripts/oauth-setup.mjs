#!/usr/bin/env node
/**
 * One-time OAuth login setup. Opens a headed Chromium window pointed at the
 * account service's login endpoint, lets the user complete Auth0 + Google
 * sign-in interactively, then dumps the post-login storage state (cookies +
 * localStorage for every origin Playwright touched) to a JSON file.
 *
 * Future automated runs (`oauth-smoke.mjs`, e2e specs) load this file via
 * `browser.newContext({ storageState })` and skip the manual login entirely.
 *
 *   node scripts/oauth-setup.mjs
 *
 * The storage state lands at `lib/account/.auth/storage-state.json`. The
 * directory is gitignored; the file is rewritten every run.
 *
 * Re-run when:
 *   - Auth0 session expires (Auth0 sessions default to ~24h)
 *   - Google sign-in cookies expire
 *   - You change Auth0 application id or callback URL
 */

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_PATH = resolve(HERE, "..", ".auth", "storage-state.json");
const ACCOUNT_BASE = process.env.ACCOUNT_BASE_URL ?? "http://localhost:3300";

await mkdir(dirname(STATE_PATH), { recursive: true });

console.log(`Opening headed Chromium against ${ACCOUNT_BASE}/api/auth/login`);
console.log(`Sign in with Google in the browser window.`);
console.log(`Storage state will be saved to ${STATE_PATH}`);

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext();
const page = await context.newPage();

await page.goto(`${ACCOUNT_BASE}/api/auth/login?returnTo=/app/`, {
  waitUntil: "domcontentloaded",
});

// Wait until the browser settles on the account origin AFTER the OAuth round
// trip — that is, the URL is on the account host AND it is NOT on a path we
// would only see mid-flow (/api/auth/login or /api/auth/callback).
async function settledOnAccount() {
  const url = page.url();
  if (!url.startsWith(ACCOUNT_BASE + "/")) return false;
  if (url.includes("/api/auth/login")) return false;
  if (url.includes("/api/auth/callback")) return false;
  return true;
}

const deadline = Date.now() + 5 * 60 * 1000; // 5 minutes
while (!(await settledOnAccount())) {
  if (Date.now() > deadline) {
    console.error("Timed out waiting for sign-in to complete.");
    await browser.close();
    process.exit(2);
  }
  await page.waitForTimeout(1000);
}

console.log(`Sign-in complete. URL is now ${page.url()}`);
await context.storageState({ path: STATE_PATH });
console.log(`Saved storage state to ${STATE_PATH}`);

await browser.close();
process.exit(0);
