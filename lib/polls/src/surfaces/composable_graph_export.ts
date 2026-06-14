import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { db, epResults, epInputs } from "../db.js";
import { eq } from "drizzle-orm";
import { config } from "../config.js";

export const composableGraphExportSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "composable_graph_export",
    category: "speculative",
    user_types: ["coding_agent", "human"],
    description: "Export poll as a composable graph node (JSON Schema, OpenAPI ref, LangChain Tool spec) and Mermaid diagrams",
    user_story:
      "As an agent composing LangGraph-style workflows, I fetch node-spec and Mermaid exports so I embed Eloquent Poll as a typed node with diagrams for operators, because graph builders need machine-readable ports and human-readable views.",
    artifacts: ["GET /api/graph/node-spec", "GET /api/graph/mermaid/:pollId"],
    detection_rule: "GET request to /api/graph/node-spec or /api/graph/mermaid/:pollId",
  },
  openapi: {
    "/api/graph/node-spec": {
      get: {
        operationId: "getGraphNodeSpec",
        summary: "Graph node specification",
        description: "Returns Eloquent Poll as a composable graph node with JSON Schema, OpenAPI ref, and LangChain Tool spec formats.",
        tags: ["Developer Tools"],
        responses: {
          "200": { description: "Node specifications in multiple formats", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    "/api/graph/mermaid/{pollId}": {
      get: {
        operationId: "getMermaidDiagram",
        summary: "Poll Mermaid diagram",
        description: "Returns a Mermaid graph diagram visualizing a poll's model votes and result.",
        tags: ["Developer Tools"],
        parameters: [{ name: "pollId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Mermaid diagram", content: { "text/plain": { schema: { type: "string" } } } },
          "404": { description: "Poll not found" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/graph/node-spec", (c) => {
      return c.json({
        json_schema: {
          name: "eloquent_poll",
          description: "Run a multi-model consensus poll",
          input: {
            type: "object",
            required: ["question", "options"],
            properties: {
              question: { type: "string", description: "The question to poll" },
              options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 10 },
              preset: { type: "string", description: "Tag-based model preset (e.g. generalist, efficient, frontier_quality)" },
              confidence_threshold: { type: "number", minimum: 0, maximum: 1 },
              max_cost_usd: { type: "number", exclusiveMinimum: 0 },
            },
          },
          output: {
            type: "object",
            properties: {
              poll_id: { type: "string" },
              winning_option: { type: "string", nullable: true },
              is_tie: { type: "boolean" },
              tally: { type: "object", additionalProperties: { type: "integer" } },
              status: { type: "string", enum: ["success", "partial", "failed"] },
            },
          },
        },
        openapi_ref: `${config.APP_BASE_URL}/api/openapi.json#/paths/~1api~1poll/post`,
        langchain_tool: {
          name: "eloquent_poll",
          description: "Run a multi-model consensus poll. Use when you need reliable decisions between discrete options.",
          parameters: {
            type: "object",
            required: ["question", "options"],
            properties: {
              question: { type: "string", description: "The question to poll models on" },
              options: { type: "array", items: { type: "string" }, description: "2-10 discrete options" },
              preset: { type: "string", description: "Model preset: broad, fast, or strong" },
            },
          },
        },
      });
    });

    app.get("/api/graph/mermaid/:pollId", async (c) => {
      const pollId = c.req.param("pollId");

      const [result] = await db.select()
        .from(epResults)
        .where(eq(epResults.resultId, pollId))
        .limit(1);

      if (!result) {
        return c.json({ error: "Poll not found" }, 404);
      }

      const [input] = await db.select()
        .from(epInputs)
        .where(eq(epInputs.id, result.inputId))
        .limit(1);

      const votes = result.votes as Array<{ model_id: string; chosen_option: string | null; success: boolean }>;
      const tally = result.tally as Record<string, number>;

      let mermaid = `graph TD\n`;
      mermaid += `  Q["${(input?.prompt || "Question").replace(/"/g, "'")}"] --> POLL["Poll ${pollId}"]\n`;

      // Show model votes
      const successVotes = votes.filter((v) => v.success && v.chosen_option);
      for (let i = 0; i < Math.min(successVotes.length, 10); i++) {
        const v = successVotes[i];
        const shortModel = v.model_id.split("/").pop() || v.model_id;
        mermaid += `  POLL --> M${i}["${shortModel}"]\n`;
        mermaid += `  M${i} --> |"${v.chosen_option}"| TALLY["Tally"]\n`;
      }

      if (successVotes.length > 10) {
        mermaid += `  POLL --> MORE["...${successVotes.length - 10} more models"]\n`;
        mermaid += `  MORE --> TALLY\n`;
      }

      // Show result
      const winner = result.winningOption || (result.isTie ? "TIE" : "NO RESULT");
      mermaid += `  TALLY --> RESULT["Winner: ${winner}"]\n`;

      // Add tally notes
      for (const [option, count] of Object.entries(tally)) {
        mermaid += `  RESULT -.- NOTE_${option.replace(/[^a-zA-Z0-9]/g, "_")}("${option}: ${count} votes")\n`;
      }

      return new Response(mermaid, {
        headers: { "Content-Type": "text/plain" },
      });
    });
  },
};