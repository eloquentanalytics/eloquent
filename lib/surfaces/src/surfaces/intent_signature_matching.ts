/**
 * intent_signature_matching — Machine-readable intent signatures that map
 * natural language to structured tool-invocation patterns.
 *
 * An NLU-fronted agent GETs /api/intents to discover the full set of intent
 * signatures, then POSTs arbitrary user text to /api/intents/match to get a
 * scored, ranked list of candidate intents. The highest-confidence match
 * tells the agent which tool invocation pattern to build next.
 *
 * The intent catalogue is generic and tool-invocation-oriented — not tied to
 * any single backend tool. Each intent has trigger phrases for lightweight
 * keyword matching and a parameter schema so the agent knows what structured
 * payload to assemble after matching.
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import type { SurfaceRegistration } from "../types.js";

interface IntentSignature {
  id: string;
  name: string;
  description: string;
  trigger_phrases: string[];
  parameters: Record<string, string | string[]>;
  example: Record<string, unknown>;
}

const INTENT_SIGNATURES: IntentSignature[] = [
  {
    id: "invoke_tool",
    name: "Invoke Tool",
    description: "Directly invoke a named tool with structured arguments",
    trigger_phrases: ["invoke", "call", "run", "execute", "use the tool", "trigger"],
    parameters: { tool: "tool name to invoke", args: "arguments object for the tool" },
    example: { tool: "mirror", args: { message: "hello" } },
  },
  {
    id: "compare_options",
    name: "Compare Options",
    description: "Compare two or more options to determine which is best for a given context",
    trigger_phrases: ["which is better", "compare", "should i use", "what's the best", "versus", "vs"],
    parameters: { question: "context for comparison", options: "choices to compare" },
    example: { question: "Which runtime for a new service?", options: ["Node.js", "Deno", "Bun"] },
  },
  {
    id: "fact_check",
    name: "Fact Check",
    description: "Verify a factual claim by querying available tools",
    trigger_phrases: ["is it true that", "fact check", "verify", "is correct", "confirm that"],
    parameters: { claim: "the statement to verify", options: ["True", "False", "Uncertain"] },
    example: { claim: "TypeScript is a strict superset of JavaScript", options: ["True", "False", "Partially true"] },
  },
  {
    id: "rank_preference",
    name: "Rank Preference",
    description: "Determine a ranked ordering among a set of options",
    trigger_phrases: ["rank", "order", "prioritize", "what order should", "sort by preference"],
    parameters: { question: "what to rank", options: "items to rank" },
    example: { question: "Rank these databases by ease of use", options: ["SQLite", "PostgreSQL", "MongoDB"] },
  },
  {
    id: "decision_support",
    name: "Decision Support",
    description: "Get structured guidance on a decision with real consequences",
    trigger_phrases: ["should i", "what should", "decide between", "help me choose", "which should"],
    parameters: { question: "decision context", options: "available choices" },
    example: { question: "Should we migrate to microservices?", options: ["Yes, migrate now", "No, keep monolith", "Partial migration"] },
  },
];

export const intentSignatureMatchingSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "intent_signature_matching",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Machine-readable intent signatures for matching natural language to tool-invocation patterns",
    user_story:
      "As an NLU-fronted agent, I list intents and POST fuzzy user text to /api/intents/match so I map messy natural language to structured tool-invocation patterns, because users rarely speak in clean tool-name-plus-args JSON.",
    artifacts: ["GET /api/intents", "POST /api/intents/match"],
    detection_rule: "GET request to /api/intents or POST to /api/intents/match",
  },
  openapi: {
    "/api/intents": {
      get: {
        operationId: "listIntents",
        summary: "List intent signatures",
        description:
          "Returns all registered intent signatures with trigger phrases and parameter schemas for matching natural language to tool-invocation patterns.",
        tags: ["Developer Tools"],
        responses: {
          "200": { description: "Intent signatures", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    "/api/intents/match": {
      post: {
        operationId: "matchIntent",
        summary: "Match text to intent",
        description: "Matches a natural language string against registered intent signatures and returns scored matches.",
        tags: ["Developer Tools"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["text"],
                properties: {
                  text: { type: "string", description: "Natural language text to match against intents" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Intent matches",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    matches: { type: "array", items: { type: "object" } },
                    best_match: { type: "object", nullable: true },
                  },
                },
              },
            },
          },
          "400": { description: "Missing text field" },
        },
      },
    },
  },
  mount(router) {
    router.get("/api/intents", (ctx) => {
      return ctx.json({ intents: INTENT_SIGNATURES });
    });

    router.post("/api/intents/match", async (ctx) => {
      const body = await ctx.jsonBody<{ text?: string }>();

      if (!body.text) {
        return ctx.json({ error: "text is required" }, 400);
      }

      const textLower = body.text.toLowerCase();
      const matches = INTENT_SIGNATURES
        .map((intent) => {
          const matchedPhrases = intent.trigger_phrases.filter((phrase) =>
            textLower.includes(phrase),
          );
          return {
            intent_id: intent.id,
            name: intent.name,
            confidence: matchedPhrases.length > 0 ? Math.min(matchedPhrases.length * 0.3 + 0.2, 1.0) : 0,
            matched_phrases: matchedPhrases,
          };
        })
        .filter((m) => m.confidence > 0)
        .sort((a, b) => b.confidence - a.confidence);

      return ctx.json({
        text: body.text,
        matches,
        best_match: matches[0] ?? null,
      });
    });
  },
};
