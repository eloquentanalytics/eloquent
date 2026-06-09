/**
 * sdk_generated_examples_and_quickstarts
 *
 * Artifacts:
 *   GET /api/examples          — List available code example languages
 *   GET /api/examples/:language — Fetch a ready-to-run code example
 *
 * Languages:
 *   curl        — shell script (text/x-shellscript)
 *   typescript  — TypeScript fetch example (text/typescript)
 *   python      — Python requests example (text/x-python)
 *   mcp-config  — MCP server JSON config (application/json)
 */

import type { SurfaceRegistration, MountContext } from "../types.js";

function buildExamples(config: MountContext["config"]): Record<string, { content_type: string; content: string }> {
  return {
    curl: {
      content_type: "text/x-shellscript",
      content: `#!/bin/bash
# ${config.serviceName} - cURL example
# Replace YOUR_API_KEY with your actual API key

API_KEY="YOUR_API_KEY"
BASE_URL="${config.baseUrl}"

# Invoke the list_surfaces tool
curl -s -X POST "$BASE_URL/api/tools/list_surfaces" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "message": "Hello from cURL",
    "tool": "list_surfaces"
  }' | jq .

# Check balance
curl -s "$BASE_URL/api/balance" \\
  -H "Authorization: Bearer $API_KEY" | jq .
`,
    },
    typescript: {
      content_type: "text/typescript",
      content: `// ${config.serviceName} - TypeScript example
const API_KEY = "YOUR_API_KEY";
const BASE_URL = "${config.baseUrl}";

async function runListSurfaces() {
  const response = await fetch(\`\${BASE_URL}/api/tools/list_surfaces\`, {
    method: "POST",
    headers: {
      "Authorization": \`Bearer \${API_KEY}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: "Hello from TypeScript",
      tool: "list_surfaces",
    }),
  });

  const result = await response.json();
  console.log(\`Result: \${JSON.stringify(result)}\`);
}

runListSurfaces();
`,
    },
    python: {
      content_type: "text/x-python",
      content: `"""${config.serviceName} - Python example"""
import requests

API_KEY = "YOUR_API_KEY"
BASE_URL = "${config.baseUrl}"

def run_list_surfaces():
    response = requests.post(
        f"{BASE_URL}/api/tools/list_surfaces",
        headers={
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json",
        },
        json={
            "message": "Hello from Python",
            "tool": "list_surfaces",
        },
    )
    result = response.json()
    print(f"Result: {result}")
    return result

if __name__ == "__main__":
    run_list_surfaces()
`,
    },
    "mcp-config": {
      content_type: "application/json",
      content: JSON.stringify({
        mcpServers: {
          [config.serviceName.toLowerCase().replace(/\s+/g, "-")]: {
            url: `${config.baseUrl}/api/mcp`,
            transport: "streamable-http",
            headers: {
              Authorization: "Bearer YOUR_API_KEY",
            },
          },
        },
      }, null, 2),
    },
  };
}

export const sdkGeneratedExamplesSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "sdk_generated_examples_and_quickstarts",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description: "Templated code examples for curl, TypeScript, Python, and MCP config",
    user_story:
      "As a bootstrap agent or developer assistant, I fetch /api/examples/:language for ready-to-run snippets so I wire auth, headers, and endpoints correctly on the first attempt, because copy-paste beats guessing from scattered docs.",
    artifacts: ["GET /api/examples", "GET /api/examples/:language"],
    detection_rule: "GET request to /api/examples or /api/examples/:language",
  },
  openapi: {
    "/api/examples": {
      get: {
        operationId: "listExamples",
        summary: "List available code examples",
        description: "Returns available example languages and their endpoints.",
        tags: ["Developer Tools"],
        responses: {
          "200": {
            description: "Available examples",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    available: { type: "array", items: { type: "string" } },
                    endpoints: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/examples/{language}": {
      get: {
        operationId: "getExample",
        summary: "Get code example",
        description:
          "Returns a ready-to-use code example for the specified language (curl, typescript, python, mcp-config).",
        tags: ["Developer Tools"],
        parameters: [
          {
            name: "language",
            in: "path",
            required: true,
            schema: { type: "string", enum: ["curl", "typescript", "python", "mcp-config"] },
          },
        ],
        responses: {
          "200": { description: "Code example in requested language" },
          "404": { description: "Unknown language" },
        },
      },
    },
  },
  mount(router, { config }) {
    const EXAMPLES = buildExamples(config);

    router.get("/api/examples/:language", (ctx) => {
      const language = ctx.path.split("/api/examples/")[1];
      const example = language ? EXAMPLES[language] : undefined;

      if (!example) {
        return ctx.json(
          {
            error: "Unknown language",
            available: Object.keys(EXAMPLES),
          },
          404,
        );
      }

      return new Response(example.content, {
        headers: { "Content-Type": example.content_type },
      });
    });

    router.get("/api/examples", (ctx) => {
      return ctx.json({
        available: Object.keys(EXAMPLES),
        endpoints: Object.keys(EXAMPLES).map((lang) => `/api/examples/${lang}`),
      });
    });
  },
};
