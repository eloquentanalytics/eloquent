/**
 * @surface
 * pattern_id: intent_signature_matching
 * category: speculative
 * user_types: [coding_agent]
 * description: "Machine-readable intent signatures for matching natural language to tool-invocation patterns"
 * user_story: "As an NLU-fronted agent, I list intents and POST fuzzy user text to /api/intents/match so I map messy natural language to structured tool-invocation patterns, because users rarely speak in clean tool-name-plus-args JSON."
 * artifacts: ["GET /api/intents", "POST /api/intents/match"]
 * detection_rule: "GET request to /api/intents or POST to /api/intents/match"
 *
 * @tools
 * (none — this is a document surface)
 *
 * @openapi
 * /api/intents:
 *   get:
 *     operationId: listIntents
 *     summary: List intent signatures
 *     tags: [Developer Tools]
 * /api/intents/match:
 *   post:
 *     operationId: matchIntent
 *     summary: Match text to intent
 *     tags: [Developer Tools]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/app.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { intentSignatureMatchingSurface } from "../../src/surfaces/intent_signature_matching.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(intentSignatureMatchingSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("intent_signature_matching", () => {
  describe("GET /api/intents", () => {
    it("returns 200 with intents array", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.intents)).toBe(true);
      expect(body.intents.length).toBeGreaterThanOrEqual(4);
    });

    it("each intent has required fields", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents");
      const body = await res.json();
      for (const intent of body.intents) {
        expect(intent).toHaveProperty("id");
        expect(intent).toHaveProperty("name");
        expect(intent).toHaveProperty("description");
        expect(intent).toHaveProperty("trigger_phrases");
        expect(intent).toHaveProperty("parameters");
        expect(intent).toHaveProperty("example");
        expect(Array.isArray(intent.trigger_phrases)).toBe(true);
      }
    });

    it("contains invoke_tool intent derived from registered tools", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents");
      const body = await res.json();
      const invokeIntent = body.intents.find((i: { id: string }) => i.id === "invoke_tool");
      expect(invokeIntent).toBeDefined();
      expect(invokeIntent.trigger_phrases).toContain("invoke");
    });

    it("contains compare_options intent", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents");
      const body = await res.json();
      const compare = body.intents.find((i: { id: string }) => i.id === "compare_options");
      expect(compare).toBeDefined();
      expect(compare.trigger_phrases).toContain("compare");
    });
  });

  describe("POST /api/intents/match", () => {
    it("matches compare intent for relevant text", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "which is better, Python or TypeScript?" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.text).toBe("which is better, Python or TypeScript?");
      expect(Array.isArray(body.matches)).toBe(true);
      expect(body.matches.length).toBeGreaterThan(0);
      expect(body.best_match).toBeDefined();
      expect(body.best_match.intent_id).toBe("compare_options");
    });

    it("matches fact_check intent for verification text", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "is it true that Rust is memory safe?" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.best_match).toBeDefined();
      expect(body.best_match.intent_id).toBe("fact_check");
    });

    it("returns empty matches for unrelated text", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "the weather today is sunny" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.matches).toEqual([]);
      expect(body.best_match).toBeNull();
    });

    it("returns 400 when text is missing", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBeTruthy();
    });

    it("match result has intent_id, name, confidence, and matched_phrases", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "rank these options by preference" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.best_match).toBeDefined();
      expect(body.best_match).toHaveProperty("intent_id");
      expect(body.best_match).toHaveProperty("name");
      expect(body.best_match).toHaveProperty("confidence");
      expect(body.best_match).toHaveProperty("matched_phrases");
      expect(Array.isArray(body.best_match.matched_phrases)).toBe(true);
      expect(body.best_match.confidence).toBeGreaterThan(0);
    });

    it("matches are sorted descending by confidence", async () => {
      const app = makeApp();
      const res = await app.request("/api/intents/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "should i compare and rank these options to decide between them?" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.matches.length).toBeGreaterThan(1);
      for (let i = 1; i < body.matches.length; i++) {
        expect(body.matches[i - 1].confidence).toBeGreaterThanOrEqual(body.matches[i].confidence);
      }
    });
  });
});
