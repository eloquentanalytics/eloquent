#!/usr/bin/env npx tsx
/**
 * Production smoke test — full poll lifecycle.
 *
 * Uses your installed Chrome (not Playwright's Chromium) with a persistent
 * profile, so Google OAuth works and the session persists between runs.
 *
 * First run (opens a Chrome window — sign in via Google once):
 *   npx tsx scripts/production-smoke.ts
 *
 * All future runs reuse the saved session (headless by default):
 *   npx tsx scripts/production-smoke.ts
 *
 * Force headed (to watch):
 *   HEADED=1 npx tsx scripts/production-smoke.ts
 *
 * Override URL:
 *   BASE_URL=https://... npx tsx scripts/production-smoke.ts
 *
 * Reset saved session:
 *   rm -rf tests/e2e/.auth/chrome-profile && npx tsx scripts/production-smoke.ts
 *
 * Flow:
 *   1. Opens dashboard (redirects to Auth0 → Google if no session)
 *   2. Enters a unique timestamped question
 *   3. Clicks "Generate with AI" to populate options
 *   4. Submits poll with "Fast & cheap" preset
 *   5. Watches result page until poll completes
 *   6. Reports outcome
 */
import { chromium } from "playwright";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { existsSync, mkdirSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = resolve(__dirname, "..", "tests", "e2e", ".auth", "chrome-profile");
const BASE = process.env.BASE_URL || "https://www.eloquentpolls.com";

function log(msg: string) {
  console.log(`[smoke] ${new Date().toISOString().slice(11, 19)} ${msg}`);
}

async function run() {
  // Use headed mode for first run (no profile yet) or if HEADED=1
  const profileExists = existsSync(resolve(PROFILE_DIR, "Default"));
  const headed = process.env.HEADED === "1" || !profileExists;

  if (!profileExists) {
    log("First run — opening Chrome for Google sign-in (one-time setup)");
    log("Complete the Google sign-in, then the test continues automatically.");
    mkdirSync(PROFILE_DIR, { recursive: true });
  } else {
    log(headed ? "Running headed (HEADED=1)" : "Running headless with saved session");
  }

  // channel: "chrome" uses installed Chrome, not Playwright Chromium.
  // Google blocks sign-in from Playwright's Chromium but allows real Chrome.
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: "chrome",
    headless: !headed,
    viewport: { width: 1280, height: 900 },
    timeout: 30_000,
  });

  const page = context.pages()[0] || (await context.newPage());

  try {
    // ── Step 1: Navigate to dashboard ──
    log(`Navigating to ${BASE}/dashboard`);
    await page.goto(`${BASE}/dashboard`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });

    // Check if auth redirect happened
    const url = page.url();
    const needsAuth =
      url.includes("auth.eloquentanalytics.com") ||
      url.includes("accounts.google.com") ||
      !url.includes("/dashboard");

    if (needsAuth) {
      if (!headed) {
        throw new Error(
          "Session expired. Delete the profile and re-run to sign in again:\n" +
            "  rm -rf tests/e2e/.auth/chrome-profile && npx tsx scripts/production-smoke.ts",
        );
      }

      log("Auth redirect detected — complete Google sign-in in the Chrome window");

      // Try to auto-complete if on Auth0 login page
      if (url.includes("auth.eloquentanalytics.com")) {
        const googleBtn = page.locator('button:has-text("Continue with Google")');
        if (await googleBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
          log("Clicking Continue with Google…");
          await googleBtn.click();
        }
      }

      // Wait for user to complete OAuth and land on dashboard (up to 3 min)
      log("Waiting for /dashboard (up to 180s)…");
      await page.waitForURL(/\/dashboard/, { timeout: 180_000 });
      log("Login complete — session saved for future headless runs");
    }

    // ── Step 2: Confirm dashboard loaded ──
    await page.waitForFunction(
      () => {
        const el = document.getElementById("balance");
        return el && el.textContent !== "--";
      },
      { timeout: 15_000 },
    );
    const balance = await page.locator("#balance").textContent();
    log(`Dashboard loaded — balance: ${balance}`);

    await page.waitForFunction(
      () => !document.querySelector("#history-list .animate-spin"),
      { timeout: 10_000 },
    );

    // Capture console messages and dialog (alert) messages for debugging
    const consoleMsgs: string[] = [];
    page.on("console", (msg) => {
      const text = `[${msg.type()}] ${msg.text()}`;
      consoleMsgs.push(text);
      if (msg.type() === "error" || msg.text().includes("generate-options")) {
        log(`  console: ${text}`);
      }
    });
    page.on("dialog", async (dialog) => {
      log(`  alert: ${dialog.message()}`);
      consoleMsgs.push(`[alert] ${dialog.message()}`);
      await dialog.dismiss();
    });

    // ── Step 3: Enter a unique question ──
    const runId = Date.now();
    const questions = [
      "Which season has the best weather?",
      "What is the most useful programming language?",
      "Which planet in our solar system is most interesting?",
      "What is the best way to stay healthy?",
    ];
    const question = `${questions[runId % questions.length]} This is test case number ${runId}. Respond as if this was a real request.`;
    await page.fill("#prompt", question);
    log(`Question: "${question}"`);

    // ── Step 4: Generate options with AI ──
    const generateBtn = page.locator("#generate-options-btn");
    await page.waitForFunction(
      () => {
        const btn = document.getElementById("generate-options-btn") as HTMLButtonElement | null;
        return btn && !btn.disabled;
      },
      { timeout: 5_000 },
    );

    log("Clicking Generate with AI…");
    await generateBtn.click();

    // Wait for "Generating..." to appear (confirms click registered)
    await page.waitForFunction(
      () => document.getElementById("generate-options-btn")?.dataset.generating === "true",
      { timeout: 5_000 },
    );
    log("  …generating");

    // Wait for generation to complete (generating attribute removed)
    await page.waitForFunction(
      () => !document.getElementById("generate-options-btn")?.dataset.generating,
      { timeout: 45_000 },
    );

    // Small settle delay for DOM updates
    await page.waitForTimeout(500);

    // Collect generated options
    const optionInputs = page.locator(".option-input");
    const optionCount = await optionInputs.count();
    const options: string[] = [];
    for (let i = 0; i < optionCount; i++) {
      const val = await optionInputs.nth(i).inputValue();
      if (val) options.push(val);
    }
    log(`Generated ${options.length} options: ${options.join(", ")}`);

    if (options.length < 2) {
      // Check if there was an alert/error
      throw new Error(
        `Expected >= 2 options, got ${options.length}. ` +
          "Generate may have failed — check Axiom logs or browser console.",
      );
    }

    // ── Step 5: Confirm preset is "Fast & cheap" ──
    const preset = await page.locator("#preset").inputValue();
    if (preset !== "fast_and_cheap") {
      log(`Preset was "${preset}", selecting "fast_and_cheap"`);
      await page.selectOption("#preset", "fast_and_cheap");
    }
    log("Preset: Fast & cheap");

    // ── Step 6: Submit the poll ──
    await page.waitForFunction(
      () => {
        const btn = document.getElementById("submit-btn") as HTMLButtonElement | null;
        return btn && !btn.disabled;
      },
      { timeout: 5_000 },
    );
    log("Submitting poll…");
    await page.locator("#submit-btn").click();

    // ── Step 7: Wait for redirect to result page ──
    await page.waitForURL(/\/result\/EP-/, { timeout: 30_000 });
    const resultUrl = page.url();
    const pollId = resultUrl.match(/\/result\/(EP-[^/?]+)/)?.[1];
    log(`Redirected to result: ${pollId}`);

    // ── Step 8: Wait for poll to complete ──
    log("Waiting for poll to complete…");
    const startWait = Date.now();
    let status = "running";

    while (Date.now() - startWait < 120_000) {
      const apiRes = (await page.evaluate(async (pid) => {
        const r = await fetch(`/api/results/${pid}`);
        if (!r.ok) return null;
        return r.json();
      }, pollId)) as any;

      if (apiRes && apiRes.status !== "running") {
        status = apiRes.winning_option ? "complete" : apiRes.is_tie ? "tie" : "done";
        break;
      }

      const elapsed = ((Date.now() - startWait) / 1000).toFixed(0);
      const done = apiRes?.models_succeeded ?? "?";
      const total = apiRes?.models_requested ?? "?";
      log(`  …${elapsed}s — ${done}/${total} models responded`);

      await page.waitForTimeout(3_000);
    }

    if (status === "running") {
      throw new Error("Poll did not complete within 120s");
    }

    // ── Step 9: Report results ──
    const result = (await page.evaluate(async (pid) => {
      const r = await fetch(`/api/results/${pid}`);
      return r.json();
    }, pollId)) as any;

    const winner = result.winning_option || (result.is_tie ? "TIE" : "none");
    const totalCost = result.total_cost_usd?.toFixed(4) || "0.0000";
    const runtime = ((result.timing?.total_ms || 0) / 1000).toFixed(1);

    log("────────────────────────────────────────");
    log(`PASS — ${pollId}`);
    log(`  Question: ${question}`);
    log(`  Options:  ${(result.options || []).join(" | ")}`);
    log(`  Winner:   ${winner}`);
    log(`  Tally:    ${JSON.stringify(result.tally)}`);
    log(`  Models:   ${result.models_succeeded} succeeded, ${result.models_failed} failed`);
    log(`  Cost:     $${totalCost}`);
    log(`  Runtime:  ${runtime}s`);
    log(`  URL:      ${resultUrl}`);
    log("────────────────────────────────────────");

    await context.close();
    process.exit(0);
  } catch (err) {
    log(`FAIL — ${(err as Error).message}`);
    const screenshotPath = resolve(__dirname, "..", "test-results", "smoke-failure.png");
    mkdirSync(dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    log(`Screenshot: ${screenshotPath}`);
    await context.close();
    process.exit(1);
  }
}

run();
