import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";

export const contentSignalHttpHeaderSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "content_signal_http_header_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "Content-Signal HTTP response headers declaring AI usage preferences per content",
    user_story:
      "As an AI agent or crawler, I read Content-Signal headers to know whether content can be used for training, inference, or search, because robots.txt only covers crawl-time and these headers provide per-response granularity.",
    artifacts: ["Content-Signal response header"],
    detection_rule: "Response includes Content-Signal header with ai-train, ai-input, search values",
    standard_refs: ["Content Signals Policy", "IETF draft-ietf-aipref-attach"],
  },
  mount(app: Hono) {
    app.use("*", async (c, next) => {
      await next();

      const path = c.req.path;
      const ct = c.res.headers.get("Content-Type") || "";

      // Emit on HTML, markdown, and documentation responses
      const isContent =
        ct.includes("text/html") ||
        ct.includes("text/markdown") ||
        ct.includes("text/plain") ||
        path === "/llms.txt" ||
        path === "/llms-full.txt" ||
        path === "/api/docs";

      if (isContent) {
        c.res.headers.set("Content-Signal", "search=yes, ai-input=yes, ai-train=no");
      }
    });
  },
};