import { serve } from "@hono/node-server";
import { createLogger } from "eloquentsurfaces";
import { config } from "./config.js";
import service from "./service.js";

// One shared pino logger for the entire account service. Stdout-only — routed
// to journald via the Docker journald log driver (see ENVIRONMENT.md). The
// surfaces default-sink binding (so surface_activation events flow through the
// same pino instance) happens inside the createApp factory, via
// installHonoLogging(app, log).
const log = createLogger({ service: "account" });

process.on("uncaughtException", (err) => {
  log.fatal({ err }, "uncaught_exception");
  log.flush(() => process.exit(1));
});
process.on("unhandledRejection", (reason) => {
  log.fatal({ reason }, "unhandled_rejection");
});

const app = await service.createApp(process.env, { logger: log });

serve({ fetch: app.fetch, port: config.PORT }, () => {
  log.info({ port: config.PORT }, "account_listening");
});
