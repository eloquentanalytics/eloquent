/**
 * Runnable reference deployment: `npm run example` (or `tsx examples/reference`).
 * Starts the full surface fleet on a backend of { mirror, llm } and logs every
 * surface_activation event to stdout.
 */

import { serve } from "@hono/node-server";
import { createReferenceApp } from "../../src/reference/app.js";

const port = Number(process.env.PORT ?? 8787);
const baseUrl = process.env.BASE_URL ?? `http://localhost:${port}`;

const app = createReferenceApp({
  serviceName: "Eloquent Surfaces Reference",
  baseUrl,
  contact: "ops@example.com",
});

serve({ fetch: app.fetch, port }, (info) => {
  console.error(`reference app listening on http://localhost:${info.port}`);
  console.error("try:");
  console.error(`  curl ${baseUrl}/robots.txt`);
  console.error(`  curl ${baseUrl}/.well-known/agent.json`);
  console.error(`  curl ${baseUrl}/api/surfaces`);
  console.error(`  curl -X POST ${baseUrl}/api/echo -d '{"hello":"world"}'`);
  console.error(`  curl -X POST ${baseUrl}/api/complete -d '{"prompt":"is the sky blue?"}'`);
});
