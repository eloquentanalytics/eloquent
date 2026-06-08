import { serve } from "@hono/node-server";
import cron from "node-cron";
import { setDefaultSinkLogger } from "eloquentsurfaces";
import { config } from "./config.js";
import { app } from "./app.js";
import { initDialai } from "./lib/dial/setup.js";
import { log } from "./lib/logger.js";
import { assertRuntimeSecurity } from "./lib/runtime-security.js";

// Bind the shared logger as the surfaces default-sink logger so
// `surface_activation` telemetry events flow through the same pino instance
// as `http_request` / `request_error`. Must happen before any surface mounts
// fire activation events.
setDefaultSinkLogger(log);

export { app };

async function main() {
  assertRuntimeSecurity({
    NODE_ENV: config.NODE_ENV,
    e2eTestMode: config.E2E_TEST_MODE,
    STRIPE_SECRET_KEY: config.STRIPE_SECRET_KEY,
  });

  await initDialai();

  const port = config.PORT;
  log.info({ port }, "polls_starting");
  serve({ fetch: app.fetch, port }, (info) => {
    log.info({ port: info.port }, "polls_listening");

    // Meter event reconciliation cron — every 5 minutes
    if (config.CRON_SECRET) {
      cron.schedule("*/5 * * * *", async () => {
        try {
          await fetch(`http://localhost:${info.port}/api/internal/reconcile-meter-events`, {
            method: "POST",
            headers: { Authorization: `Bearer ${config.CRON_SECRET}` },
          });
        } catch (err) {
          log.error({ err }, "reconcile_meter_events_cron_failed");
        }
      });
      log.info({ schedule: "*/5 * * * *" }, "meter_event_reconciliation_cron_scheduled");
    }
  });
}

main().catch((err) => {
  log.error({ err }, "polls_start_failed");
  process.exit(1);
});

process.on("uncaughtException", (err) => {
  log.fatal({ err }, "uncaught_exception");
  log.flush(() => process.exit(1));
});
process.on("unhandledRejection", (reason) => {
  log.fatal({ reason }, "unhandled_rejection");
});

// Flush pino on graceful shutdown so any buffered async-transport lines hit
// stdout (and thus journald) before the process exits.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "polls_shutdown_signal");
    log.flush((err) => {
      if (err) {
        // Best-effort — surfacing through console because the logger itself
        // is the thing we just failed to flush.
        console.error("pino flush error on shutdown:", err);
      }
      process.exit(0);
    });
  });
}
