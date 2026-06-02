import { defineConfig } from "@playwright/test";

const STAGING_URL = "https://eloquentpoll-staging.onrender.com";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: process.env.BASE_URL || STAGING_URL,
    headless: true,
    extraHTTPHeaders: {
      Accept: "application/json",
    },
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
      timeout: 60_000,
    },
  ],
});
