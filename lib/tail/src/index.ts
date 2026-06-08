import { serve } from "@hono/node-server";
import { config } from "./config.js";
import service from "./service.js";

const { app, injectWebSocket } = await service.createApp(process.env);

const server = serve({ fetch: app.fetch, port: config.PORT }, () => {
  console.log(`tail listening on :${config.PORT}`);
});

injectWebSocket(server);
