import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";

export const markdownTokenBudgetHeaderSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "markdown_token_budget_header_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "x-markdown-tokens header with approximate token count for markdown responses",
    user_story:
      "As an agent budgeting context window tokens, I read the x-markdown-tokens header before consuming a document so I know whether the content fits my remaining budget, because downloading large docs only to discard them wastes latency.",
    artifacts: ["x-markdown-tokens response header"],
    detection_rule: "Markdown/text responses include x-markdown-tokens header",
    standard_refs: ["Cloudflare Markdown for Agents"],
  },
  mount(app: Hono) {
    app.use("*", async (c, next) => {
      await next();

      const ct = c.res.headers.get("Content-Type") || "";
      const path = c.req.path;

      const isMarkdownContent =
        ct.includes("text/markdown") ||
        ct.includes("text/plain") ||
        path === "/llms.txt" ||
        path === "/llms-full.txt";

      if (!isMarkdownContent) return;

      // Estimate tokens from content length: ~4 chars per token for English text
      const contentLength = c.res.headers.get("Content-Length");
      if (contentLength) {
        const tokens = Math.ceil(parseInt(contentLength, 10) / 4);
        c.res.headers.set("x-markdown-tokens", String(tokens));
      } else {
        // Clone and measure if no Content-Length
        const cloned = c.res.clone();
        const text = await cloned.text();
        const tokens = Math.ceil(text.length / 4);
        c.res.headers.set("x-markdown-tokens", String(tokens));
      }
    });
  },
};