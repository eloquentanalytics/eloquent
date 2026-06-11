/**
 * Node entrypoint for the deployable surfaces catalog service.
 *
 * The library's public API is exported from `./index.ts`; this file is the
 * thin process-level wrapper that boots the ServiceModule and starts a
 * Node HTTP listener. It is what the Docker image's entrypoint runs
 * (`node dist/main.js`).
 *
 * Mirrors the bootstrap shape of lib/account/src/index.ts,
 * lib/models/src/index.ts, lib/agents/src/index.ts, etc.
 */

import { serve } from "@hono/node-server";
import service from "./service.js";

const port = Number(process.env.PORT ?? 3000);

const app = await service.createApp(process.env);

serve({ fetch: app.fetch, port }, () => {
  // The surfaces library does not ship its own pino instance from main —
  // each call into mountAll uses its provided telemetry sink. Stdout here
  // is intentional and lands in journald via the docker logging driver.
  console.log(JSON.stringify({
    level: "info",
    service: "surfaces",
    time: new Date().toISOString(),
    port,
    msg: "surfaces_listening",
  }));
});
