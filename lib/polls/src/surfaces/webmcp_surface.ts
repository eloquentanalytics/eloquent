import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { config } from "../config.js";

export const webmcpSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "webmcp_surface",
    category: "speculative",
    user_types: ["browser_agent"],
    description: "WebMCP browser API exposing tools via navigator.modelContext for in-browser AI agents",
    user_story:
      "As an AI agent running in a browser (e.g., Chrome's built-in AI), I access navigator.modelContext to discover and invoke site tools directly without API keys or authentication flows, because WebMCP standardizes browser-native tool exposure.",
    artifacts: ["JavaScript: navigator.modelContext.registerTool()"],
    detection_rule: "Browser detects WebMCP tools via navigator.modelContext API",
    standard_refs: ["WebMCP Specification (W3C Web Machine Learning CG)"],
  },
  mount(app: Hono) {
    // Serve WebMCP initialization script as a standalone JavaScript file
    // Pages must include this via: <script src="/webmcp.js"></script>
    app.get("/webmcp.js", (c) => {
      const webmcpScript = `// WebMCP: Expose Eloquent Poll tools to browser-based AI agents
// Eloquent Poll - Multi-model consensus polling service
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

  // Tool 1: poll_question
  navigator.modelContext.registerTool({
    name: 'poll_question',
    title: 'Poll Question',
    description: 'Submit a poll question with discrete options. AI models vote on their preferred option using First Past the Post. Returns the winning option, vote tally, and confidence.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The question to poll models on'
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'The options to vote on (2-10 choices)',
          minItems: 2,
          maxItems: 10
        },
        preset: {
          type: 'string',
          enum: ['broad', 'fast', 'strong'],
          description: 'Model preset: broad (50-100+ models), fast (30-50), strong (20-40 frontier). Default: broad'
        }
      },
      required: ['question', 'options']
    },
    annotations: { readOnlyHint: false },
    execute: async function(input, client) {
      var response = await fetch('${config.APP_BASE_URL}/api/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: input.question,
          options: input.options,
          preset: input.preset || 'broad',
          surface: 'webmcp_surface'
        }),
        credentials: 'include'
      });

      if (!response.ok) {
        var error = await response.json();
        return { content: [{ type: 'text', text: error.error || 'Poll failed' }], isError: true };
      }

      var result = await response.json();
      return {
        content: [{ type: 'text', text: JSON.stringify({
          poll_id: result.poll_id,
          winning_option: result.winning_option,
          is_tie: result.is_tie,
          tally: result.tally,
          models_succeeded: result.models_succeeded,
          early_terminated: result.early_terminated
        }) }]
      };
    }
  }, opts);

  // Tool 2: get_balance
  navigator.modelContext.registerTool({
    name: 'get_balance',
    title: 'Get Balance',
    description: 'Check your remaining account balance. Returns current balance in USD.',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    annotations: { readOnlyHint: true },
    execute: async function(input, client) {
      // Balance is federated to the account service (account.eloquentanalytics.com).
      var response = await fetch('https://account.eloquentanalytics.com/api/balance', {
        method: 'GET',
        credentials: 'include'
      });

      if (!response.ok) {
        return { content: [{ type: 'text', text: 'Failed to fetch balance' }], isError: true };
      }

      var data = await response.json();
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    }
  }, opts);

  console.debug('[WebMCP] Registered 2 tools: poll_question, get_balance');
})();`;

      return new Response(webmcpScript, {
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    });
  },
};