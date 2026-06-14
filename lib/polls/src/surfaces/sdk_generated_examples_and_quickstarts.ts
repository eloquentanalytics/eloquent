import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { config } from "../config.js";

const EXAMPLES: Record<string, { content_type: string; content: string }> = {
  curl: {
    content_type: "text/x-shellscript",
    content: `#!/bin/bash
# Eloquent Poll - cURL example
# Replace YOUR_API_KEY with your actual API key

API_KEY="YOUR_API_KEY"
BASE_URL="${config.APP_BASE_URL}"

# Run a poll
curl -s -X POST "$BASE_URL/api/poll" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "question": "Which programming language is best for building web APIs?",
    "options": ["Python", "TypeScript", "Go", "Rust"],
    "preset": "efficient",
    "confidence_threshold": 0.85
  }' | jq .

# Check balance (federated to the account service)
curl -s "https://account.eloquentanalytics.com/api/balance" \\
  -H "Authorization: Bearer $API_KEY" | jq .
`,
  },
  typescript: {
    content_type: "text/typescript",
    content: `// Eloquent Poll - TypeScript example
const API_KEY = "YOUR_API_KEY";
const BASE_URL = "${config.APP_BASE_URL}";

async function runPoll() {
  const response = await fetch(\`\${BASE_URL}/api/poll\`, {
    method: "POST",
    headers: {
      "Authorization": \`Bearer \${API_KEY}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      question: "Which framework should we use for our new project?",
      options: ["Next.js", "Remix", "SvelteKit", "Astro"],
      preset: "generalist",
      confidence_threshold: 0.95,
      max_cost_usd: 0.50,
    }),
  });

  const result = await response.json();
  console.log(\`Winner: \${result.winning_option}\`);
  console.log(\`Tally: \${JSON.stringify(result.tally)}\`);
  console.log(\`Poll ID: \${result.poll_id}\`);
}

runPoll();
`,
  },
  python: {
    content_type: "text/x-python",
    content: `"""Eloquent Poll - Python example"""
import requests

API_KEY = "YOUR_API_KEY"
BASE_URL = "${config.APP_BASE_URL}"

def run_poll():
    response = requests.post(
        f"{BASE_URL}/api/poll",
        headers={
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json",
        },
        json={
            "question": "Which database is better for time-series data?",
            "options": ["TimescaleDB", "InfluxDB", "ClickHouse"],
            "preset": "efficient",
        },
    )
    result = response.json()
    print(f"Winner: {result['winning_option']}")
    print(f"Tally: {result['tally']}")
    return result

if __name__ == "__main__":
    run_poll()
`,
  },
  "mcp-config": {
    content_type: "application/json",
    content: JSON.stringify({
      mcpServers: {
        "eloquent-poll": {
          url: `${config.APP_BASE_URL}/api/mcp`,
          transport: "streamable-http",
          headers: {
            Authorization: "Bearer YOUR_API_KEY",
          },
        },
      },
    }, null, 2),
  },
};

export const sdkGeneratedExamplesSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "sdk_generated_examples_and_quickstarts",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description: "Templated code examples for curl, TypeScript, Python, and MCP config",
    user_story:
      "As a bootstrap agent or developer assistant, I fetch /api/examples/:language for ready-to-run snippets so I wire auth, headers, and endpoints correctly on the first attempt, because copy-paste beats guessing from scattered docs.",
    artifacts: ["GET /api/examples/:language"],
    detection_rule: "GET request to /api/examples/:language",
  },
  openapi: {
    "/api/examples": {
      get: {
        operationId: "listExamples",
        summary: "List available code examples",
        description: "Returns available example languages and their endpoints.",
        tags: ["Developer Tools"],
        responses: {
          "200": { description: "Available examples", content: { "application/json": { schema: { type: "object", properties: { available: { type: "array", items: { type: "string" } }, endpoints: { type: "array", items: { type: "string" } } } } } } },
        },
      },
    },
    "/api/examples/{language}": {
      get: {
        operationId: "getExample",
        summary: "Get code example",
        description: "Returns a ready-to-use code example for the specified language (curl, typescript, python, mcp-config).",
        tags: ["Developer Tools"],
        parameters: [{ name: "language", in: "path", required: true, schema: { type: "string", enum: ["curl", "typescript", "python", "mcp-config"] } }],
        responses: {
          "200": { description: "Code example in requested language" },
          "404": { description: "Unknown language" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/examples/:language", (c) => {
      const language = c.req.param("language");
      const example = EXAMPLES[language];

      if (!example) {
        return c.json({
          error: "Unknown language",
          available: Object.keys(EXAMPLES),
        }, 404);
      }

      return new Response(example.content, {
        headers: { "Content-Type": example.content_type },
      });
    });

    app.get("/api/examples", (c) => {
      return c.json({
        available: Object.keys(EXAMPLES),
        endpoints: Object.keys(EXAMPLES).map((lang) => `/api/examples/${lang}`),
      });
    });
  },
};