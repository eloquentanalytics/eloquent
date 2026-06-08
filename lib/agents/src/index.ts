import { serve } from "@hono/node-server";
import { config } from "./config.js";
import service from "./service.js";

const app = await service.createApp(process.env);

serve({ fetch: app.fetch, port: config.PORT }, () => {
  console.log(`agents listening on :${config.PORT}`);
});
