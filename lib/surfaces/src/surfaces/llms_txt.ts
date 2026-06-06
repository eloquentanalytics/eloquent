import { generateSurfacesMarkdown } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";
import { renderServiceProfileMarkdown } from "./service_profile.js";

export const llmsTxtSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "llms_txt",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "LLM-optimized documentation at /llms.txt generated from the surface registry",
    user_story:
      "As an LLM agent doing web-style discovery, I fetch /llms.txt to ingest a curated, model-tuned doc slice, because it is faster and cleaner than scraping marketing pages.",
    artifacts: ["GET /llms.txt"],
    detection_rule: "GET request to /llms.txt",
    standard_refs: ["llms.txt"],
  },
  openapi: {
    "/llms.txt": {
      get: {
        operationId: "getLlmsTxt",
        summary: "LLM documentation index",
        description: "Markdown index of the service and its discovery/interaction surfaces.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "llms.txt", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/llms.txt", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const header = `# ${config.serviceName}

> ${config.serviceName} exposes a fleet of agent-facing surfaces. Base URL: ${base}
${config.contact ? `> Contact: ${config.contact}\n` : ""}
`;
      const profile = config.serviceProfile
        ? renderServiceProfileMarkdown(config.serviceProfile) + "\n"
        : "";
      ctx.setHeader("Content-Type", "text/plain; charset=utf-8");
      ctx.setHeader("Cache-Control", "public, max-age=3600");
      return ctx.text(header + profile + generateSurfacesMarkdown(config.serviceName));
    });
  },
};
