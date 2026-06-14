import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { config } from "../config.js";
import { emitSurfaceEvent, generateRequestId, computeVisitorFingerprint, classifyUserAgent } from "../lib/surface-events.js";
import { getClientIp } from "../middleware/rate-limit.js";
import { getAuth } from "eloquentsurfaces/auth";

export const linkHeadersSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "link_headers_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "RFC 8288 Link headers on homepage for agent resource discovery",
    user_story:
      "As an agent fetching the homepage, I parse Link headers to discover API catalog, OpenAPI spec, documentation, and other resources without parsing HTML, because RFC 8288 Link headers provide machine-readable navigation.",
    artifacts: ["Link headers on GET /"],
    detection_rule: "Link header present in response to GET /",
    standard_refs: ["RFC 8288", "RFC 9727"],
  },
  mount(app: Hono) {
    // Add Link headers to homepage - use wildcard to ensure it runs
    app.use("*", async (c, next) => {
      // Only add Link headers to the homepage
      if (c.req.path === "/" && c.req.method === "GET") {
        const start = Date.now();
        const requestId = c.get("requestId") || generateRequestId();
        c.set("requestId", requestId);

        await next();

        // Only add Link headers to HTML responses, not markdown or other content types
        const contentType = c.res.headers.get("Content-Type") || "";
        if (!contentType.includes("text/html")) {
          return; // Don't modify non-HTML responses
        }

        // After the route handler creates the response, add Link headers
        const baseUrl = config.APP_BASE_URL;
        const links = [
          `<${baseUrl}/.well-known/api-catalog>; rel="api-catalog"`,
          `<${baseUrl}/api/openapi.json>; rel="service-desc"; type="application/json"`,
          `<${baseUrl}/api/docs>; rel="service-doc"; type="text/html"`,
          `<${baseUrl}/api/health>; rel="status"; type="application/json"`,
          `<${baseUrl}/llms.txt>; rel="alternate"; type="text/plain"; title="LLM Documentation"`,
          `<${baseUrl}/.well-known/ai-plugin.json>; rel="plugin-manifest"`,
          `<${baseUrl}/.well-known/agent.json>; rel="agent-card"`,
          `<${baseUrl}/sitemap.xml>; rel="sitemap"; type="application/xml"`,
        ];

        // Clone the response and add Link header
        const originalResponse = c.res;

        // Read the body into memory to avoid stream locking issues
        const clonedResponse = originalResponse.clone();
        const body = await clonedResponse.arrayBuffer();
        const newHeaders = new Headers(originalResponse.headers);
        newHeaders.set("Link", links.join(", "));

        c.res = new Response(body, {
          status: originalResponse.status,
          statusText: originalResponse.statusText,
          headers: newHeaders,
        });

        // Emit surface activation event
        const ua = c.req.header("user-agent") || "";
        const classified = classifyUserAgent(ua);
        const ip = getClientIp(c);

        emitSurfaceEvent({
          timestamp: new Date().toISOString(),
          event: "surface_activation",
          request_id: requestId,
          surface_id: "link_headers_surface",
          surface_category: "emerging",
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          latency_ms: Date.now() - start,
          client_ip: ip,
          client_type: classified.type,
          client_pattern: classified.matched_pattern,
          user_agent: ua,
          user_id: getAuth(c)?.specialistId ?? undefined,
          visitor_fingerprint: computeVisitorFingerprint(ip, ua),
        });
      } else {
        await next();
      }
    });
  },
};