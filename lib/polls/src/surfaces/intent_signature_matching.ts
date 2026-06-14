import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";

const INTENT_SIGNATURES = [
  {
    id: "compare_options",
    name: "Compare Options",
    description: "Compare two or more options to determine which is best for a given context",
    trigger_phrases: ["which is better", "compare", "should I use X or Y", "what's the best"],
    parameters: { question: "context for comparison", options: "choices to compare" },
    example: { question: "Which database for a startup?", options: ["PostgreSQL", "MongoDB", "SQLite"] },
  },
  {
    id: "fact_check",
    name: "Fact Check",
    description: "Verify a factual claim by polling multiple models",
    trigger_phrases: ["is it true that", "fact check", "verify", "is X correct"],
    parameters: { question: "the claim to verify", options: ["True", "False", "Uncertain"] },
    example: { question: "Is Rust memory-safe without a garbage collector?", options: ["True", "False", "Partially true"] },
  },
  {
    id: "rank_preference",
    name: "Rank Preference",
    description: "Determine consensus preference ranking among options",
    trigger_phrases: ["rank", "order", "prioritize", "what order should"],
    parameters: { question: "what to rank", options: "items to rank" },
    example: { question: "Rank these JS runtimes by developer experience", options: ["Node.js", "Deno", "Bun"] },
  },
  {
    id: "decision_support",
    name: "Decision Support",
    description: "Get multi-model consensus on a decision with real consequences",
    trigger_phrases: ["should I", "what should", "decide between", "help me choose"],
    parameters: { question: "decision context", options: "available choices" },
    example: { question: "Should we migrate to microservices?", options: ["Yes, migrate now", "No, keep monolith", "Partial migration"] },
  },
];

export const intentSignatureMatchingSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "intent_signature_matching",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Machine-readable intent signatures for matching natural language to poll patterns",
    user_story:
      "As an NLU-fronted agent, I list intents and POST fuzzy user text to /api/intents/match so I map messy natural language to structured poll patterns, because users rarely speak in clean question-plus-options JSON.",
    artifacts: ["GET /api/intents", "POST /api/intents/match"],
    detection_rule: "GET request to /api/intents or POST to /api/intents/match",
  },
  openapi: {
    "/api/intents": {
      get: {
        operationId: "listIntents",
        summary: "List intent signatures",
        description: "Returns all registered intent signatures with trigger phrases and parameter schemas for matching natural language to poll patterns.",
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
          "200": { description: "Intent matches", content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" }, matches: { type: "array", items: { type: "object" } }, best_match: { type: "object", nullable: true } } } } } },
          "400": { description: "Missing text field" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/intents", (c) => {
      return c.json({ intents: INTENT_SIGNATURES });
    });

    app.post("/api/intents/match", async (c) => {
      const body = await c.req.json<{ text: string }>();

      if (!body.text) {
        return c.json({ error: "text is required" }, 400);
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

      return c.json({
        text: body.text,
        matches,
        best_match: matches[0] || null,
      });
    });
  },
};