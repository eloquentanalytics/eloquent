import type { SurfaceRegistration } from "../types.js";

/**
 * Pass-through surface: stamps RFC 8288 Link headers on the homepage response.
 * Demonstrates the emit-when-acted rule — it matches every request via use("*")
 * but only mutates (and therefore only emits) for GET / HTML responses.
 */
export const linkHeadersSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "link_headers",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "RFC 8288 Link headers on the homepage for agent resource discovery",
    user_story:
      "As an agent fetching the homepage, I parse Link headers to discover the API catalog, agent card, and llms.txt without parsing HTML, because RFC 8288 Link headers provide machine-readable navigation.",
    artifacts: ["Link header on GET /"],
    detection_rule: "Link header present in response to GET /",
    standard_refs: ["RFC 8288", "RFC 9727"],
  },
  mount(router, { config }) {
    const base = config.baseUrl.replace(/\/$/, "");
    router.use("*", async (ctx, next) => {
      await next();
      if (ctx.method !== "GET" || ctx.path !== "/") return;
      const contentType = ctx.res.headers.get("content-type") || "";
      if (!contentType.includes("text/html")) return;

      const humanPath = config.humanAppPath ?? "/app";
      const links = [
        `<${base}/.well-known/api-catalog>; rel="api-catalog"`,
        `<${base}/.well-known/agent.json>; rel="agent-card"`,
        `<${base}/.well-known/mcp/server-card.json>; rel="mcp-server-card"`,
        `<${base}/llms.txt>; rel="alternate"; type="text/plain"; title="LLM Documentation"`,
        `<${base}/sitemap.xml>; rel="sitemap"; type="application/xml"`,
        `<${base}${humanPath}>; rel="alternate"; type="text/html"; title="Human App"`,
      ];
      ctx.setHeader("Link", links.join(", "));
    });
  },
};
