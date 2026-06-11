import { serve } from "@hono/node-server";
import { config } from "./config.js";
import { log } from "./lib/logger.js";
import service from "./service.js";

const app = await service.createApp(process.env);

serve({ fetch: app.fetch, port: config.PORT }, () => {
  log.info({ port: config.PORT }, "list_listening");
});

const shutdown = (signal: string) => {
  log.info({ signal }, "list_shutdown");
  process.exit(0);
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
