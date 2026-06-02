import { serve } from "@hono/node-server";
import cron from "node-cron";
import { config } from "./config.js";
import { app } from "./app.js";
import { initDialai } from "./lib/dial/setup.js";
import { assertRuntimeSecurity } from "./lib/runtime-security.js";
import { flushAxiom } from "./middleware/axiom.js";

export { app };

async function main() {
  assertRuntimeSecurity({
    NODE_ENV: config.NODE_ENV,
    e2eTestMode: config.E2E_TEST_MODE,
    STRIPE_SECRET_KEY: config.STRIPE_SECRET_KEY,
  });

  await initDialai();

  const port = config.PORT;
  console.log(`Eloquent Poll starting on port ${port}`);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`Eloquent Poll running at http://localhost:${info.port}`);

    // Meter event reconciliation cron — every 5 minutes
    if (config.CRON_SECRET) {
      cron.schedule("*/5 * * * *", async () => {
        try {
          await fetch(`http://localhost:${info.port}/api/internal/reconcile-meter-events`, {
            method: "POST",
            headers: { Authorization: `Bearer ${config.CRON_SECRET}` },
          });
        } catch (err) {
          console.error("Reconciliation cron failed:", err);
        }
      });
      console.log("Meter event reconciliation cron scheduled (every 5 min)");
    }
  });
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});

// Flush Axiom logs on graceful shutdown
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    console.log(`Received ${signal}, flushing logs…`);
    await flushAxiom();
    process.exit(0);
  });
}
