import { chromium } from "playwright";

async function main() {
  const label = process.argv[2] || "production-cli";
  const context = await chromium.launchPersistentContext(
    "tests/e2e/.auth/chrome-profile",
    { channel: "chrome", headless: true },
  );
  const page = context.pages()[0] || (await context.newPage());
  await page.goto("https://www.eloquentpolls.com/dashboard", {
    waitUntil: "domcontentloaded",
    timeout: 15000,
  });
  const result = await page.evaluate(async (l: string) => {
    const res = await fetch("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ label: l }),
    });
    return res.json();
  }, label);
  console.log(JSON.stringify(result, null, 2));
  await context.close();
}

main();
