import { serve } from "@hono/node-server";
import { createLogger, setDefaultSinkLogger } from "eloquentsurfaces";
import { config } from "./config.js";
import service from "./service.js";

// One shared pino logger for the entire account service. Stdout-only — routed
// to journald via the Docker journald log driver (see ENVIRONMENT.md). Binding
// it as the surfaces default-sink logger means `surface_activation` telemetry
// events flow through the same instance as `http_request` / `request_error`.
const log = createLogger({ service: "account" });
setDefaultSinkLogger(log);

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
