import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { createSiteApp } from "./app.js";

const PORT = parseInt(process.env.PORT ?? "3000", 10);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

const config = {
  serviceName: "Eloquent Surfaces",
  baseUrl: BASE_URL,
};

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
const app = createSiteApp(config, {
  distributionDirs: {
    agent: join(webRoot, "agent"),
    human: join(webRoot, "human"),
  },
});

serve({ fetch: app.fetch, port: PORT }, () => {
  console.error(`eloquentsurfaces-site listening on ${BASE_URL}`);
  console.error(`  Agent console:   ${BASE_URL}/`);
  console.error(`  Human shell:     ${BASE_URL}/app/`);
  console.error(`  Surface catalog: ${BASE_URL}/api/surfaces`);
  console.error(`  Robots:          ${BASE_URL}/robots.txt`);
  console.error(`  Sitemap:         ${BASE_URL}/sitemap.xml`);
  console.error(`  A2A Agent Card:  ${BASE_URL}/.well-known/agent.json`);
  console.error(`  MCP Server Card: ${BASE_URL}/.well-known/mcp.json`);
  console.error(`  Tools:           POST ${BASE_URL}/api/tools/list_surfaces`);
  console.error(`                   POST ${BASE_URL}/api/tools/get_surface`);
});
