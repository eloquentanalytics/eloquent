/**
 * webmcp_surface — WebMCP browser API exposing tools via navigator.modelContext
 * for in-browser AI agents.
 *
 * Pages include <script src="/webmcp.js"></script> to register all available
 * tools with the browser's built-in model context. Each tool is derived
 * dynamically from collectTools() so the script stays in sync with the
 * backend's canonical descriptor set without manual updates.
 *
 * The script uses an AbortController tied to 'pagehide' so all registrations
 * are cleaned up when the page is unloaded, matching the provideContext /
 * registerTool lifecycle described in the WebMCP specification.
 *
 * References:
 * - WebMCP Specification (W3C Web Machine Learning CG)
 *   https://webmachinelearning.github.io/webmcp/
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

export const webmcpSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "webmcp_surface",
    category: "speculative",
    user_types: ["browser_agent"],
    description:
      "WebMCP browser API exposing tools via navigator.modelContext for in-browser AI agents",
    user_story:
      "As an AI agent running in a browser (e.g., Chrome's built-in AI), I access navigator.modelContext to discover and invoke site tools directly without API keys or authentication flows, because WebMCP standardizes browser-native tool exposure.",
    artifacts: ["JavaScript: navigator.modelContext.registerTool()"],
    detection_rule: "Browser detects WebMCP tools via navigator.modelContext API",
    standard_refs: ["WebMCP Specification (W3C Web Machine Learning CG)"],
  },
  openapi: {
    "/webmcp.js": {
      get: {
        operationId: "getWebMcpScript",
        summary: "WebMCP initialization script",
        description:
          "JavaScript snippet that registers all available tools with navigator.modelContext for in-browser AI agents.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "WebMCP initialization script",
            content: { "application/javascript": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    // Serve WebMCP initialization script as a standalone JavaScript file.
    // Pages must include this via: <script src="/webmcp.js"></script>
    router.get("/webmcp.js", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const tools = collectTools();

      const toolBlocks = tools
        .map((tool, i) => {
          const toolJson = JSON.stringify(
            {
              name: tool.name,
              title: tool.name
                .split("_")
                .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
                .join(" "),
              description: tool.description,
              inputSchema: tool.inputSchema,
              annotations: tool.annotations ?? {},
            },
            null,
            2,
          )
            .split("\n")
            .join("\n  ");

          return `  // Tool ${i + 1}: ${tool.name}
  navigator.modelContext.registerTool(Object.assign(${toolJson}, {
    execute: async function(input, client) {
      var response = await fetch('${base}/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'tools/call', params: { name: '${tool.name}', arguments: input } }),
        credentials: 'include'
      });

      if (!response.ok) {
        var error = await response.json().catch(function() { return {}; });
        return { content: [{ type: 'text', text: error.error || 'Tool call failed' }], isError: true };
      }

      var result = await response.json();
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  }), opts);`;
        })
        .join("\n\n");

      const toolNames = tools.map((t) => t.name).join(", ");

      const webmcpScript = `// WebMCP: Expose ${config.serviceName} tools to browser-based AI agents
// ${config.serviceName} - ${config.serviceName} tool access via WebMCP
// Spec: https://webmachinelearning.github.io/webmcp/
// Uses provideContext / registerTool pattern from the WebMCP specification
(function() {
  'use strict';

  if (!('modelContext' in navigator)) {
    console.debug('[WebMCP] navigator.modelContext not available - browser may not support WebMCP');
    return;
  }

  var controller = new AbortController();
  addEventListener('pagehide', function() { controller.abort(); }, { once: true });
  var opts = { signal: controller.signal };

${toolBlocks}

  console.debug('[WebMCP] Registered ${tools.length} tools: ${toolNames}');
})();`;

      ctx.setHeader("Content-Type", "application/javascript; charset=utf-8");
      ctx.setHeader("Cache-Control", "public, max-age=3600");
      return ctx.text(webmcpScript);
    });
  },
};
