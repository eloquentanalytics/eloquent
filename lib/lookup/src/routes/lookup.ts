import { createHash } from "node:crypto";
import { Hono } from "hono";
import { requireMaster } from "../middleware/auth.js";
import { hoursBetween, pickValue } from "../resolution.js";
import { detectNumericOutlier } from "../outliers.js";
import type { Assessor, AssessInput } from "../lib/assess.js";
import type { KeyStore } from "../lib/store.js";
import type { Assessment, KeyRecord } from "../types.js";

const MAX_HISTORY_LIMIT = 100;
const DEFAULT_HISTORY_LIMIT = 20;
const MAX_LIST_LIMIT = 200;
const DEFAULT_LIST_LIMIT = 50;

const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/;

export function parseDurationToHours(s: string): number | null {
  const m = DURATION_RE.exec(s.trim());
  if (!m) return null;
  const n = Number.parseFloat(m[1]!);
  switch (m[2]) {
    case "s":
      return n / 3600;
    case "m":
      return n / 60;
    case "h":
      return n;
    case "d":
      return n * 24;
    case "w":
      return n * 168;
    default:
      return null;
  }
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function parsePositiveInt(s: string | undefined, fallback: number, max: number): number {
  if (!s) return fallback;
  const n = Number.parseInt(s, 10);
  if (Number.isNaN(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function parseNonNegativeInt(s: string | undefined, fallback: number): number {
  if (!s) return fallback;
  const n = Number.parseInt(s, 10);
  if (Number.isNaN(n) || n < 0) return fallback;
  return n;
}

function keyToJson(k: KeyRecord) {
  return {
    key: k.key,
    assessment_count: k.assessmentCount,
    total_cost_usd: k.totalCostUsd,
    halflife_hours: k.halflifeHours,
    last_assessed_at: k.lastAssessedAt?.toISOString() ?? null,
    next_refresh_at: k.nextRefreshAt?.toISOString() ?? null,
    refresh_interval_hours: k.refreshIntervalHours,
    created_at: k.createdAt.toISOString(),
    updated_at: k.updatedAt.toISOString(),
  };
}

function assessmentToJson(a: Assessment) {
  return {
    id: a.id,
    value: a.value,
    confidence: a.confidence,
    source: a.source,
    model: a.model,
    reasoning: a.reasoning,
    tokens: a.inputTokens + a.outputTokens,
    input_tokens: a.inputTokens,
    output_tokens: a.outputTokens,
    cost_usd: a.costUsd,
    latency_ms: a.latencyMs,
    is_outlier: a.isOutlier,
    assessed_at: a.assessedAt.toISOString(),
  };
}

export interface LookupRouteDeps {
  store: KeyStore;
  assessor?: Assessor;
  defaultModel?: string;
}

export function createLookupRoutes(deps: LookupRouteDeps): Hono {
  const { store, assessor } = deps;
  const defaultModel = deps.defaultModel ?? "claude-sonnet-4";
  const app = new Hono();

  // GET /api/lookup — list keys
  app.get("/api/lookup", async (c) => {
    const prefix = c.req.query("prefix") || undefined;
    const stale = c.req.query("stale") === "true";
    const limit = parsePositiveInt(c.req.query("limit"), DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    const offset = parseNonNegativeInt(c.req.query("offset"), 0);
    const keys = await store.listKeys({ prefix, stale, limit, offset });
    return c.json({
      keys: keys.map(keyToJson),
      limit,
      offset,
    });
  });

  // GET /api/lookup/:key — pick a value, triggering an assessment when
  // the §2.1 conditions are met. Synchronous by default; `sync=false`
  // enqueues a fire-and-forget assess and returns whatever is currently
  // available.
  app.get("/api/lookup/:key", async (c) => {
    const key = c.req.param("key");

    const threshold = Number.parseFloat(c.req.query("confidence") ?? "0");
    if (Number.isNaN(threshold) || threshold < 0 || threshold > 1) {
      return c.json({ error: "Invalid confidence threshold" }, 400);
    }
    const promptParam = c.req.query("prompt");
    const maxAgeParam = c.req.query("max_age");
    const sync = c.req.query("sync") !== "false";

    let maxAgeHours: number | null = null;
    if (maxAgeParam) {
      maxAgeHours = parseDurationToHours(maxAgeParam);
      if (maxAgeHours === null) {
        return c.json({ error: "Invalid max_age duration" }, 400);
      }
    }

    if (promptParam) {
      await store.recordPrompt(key, promptParam, sha256(promptParam));
    }

    const buildResponse = async () => {
      const k = await store.getKey(key);
      const list = k
        ? await store.listAssessments({ key, limit: MAX_HISTORY_LIMIT, offset: 0 })
        : [];
      const picked = pickValue({
        assessments: list,
        halflifeHours: k?.halflifeHours ?? null,
        threshold,
        now: new Date(),
      });
      return {
        key,
        value: picked?.assessment.value ?? null,
        confidence: picked?.decayedConfidence ?? 0,
        assessed_at: picked?.assessment.assessedAt.toISOString() ?? null,
        assessment_count: k?.assessmentCount ?? 0,
        cost_usd: k?.totalCostUsd ?? 0,
      };
    };

    // Decide whether to trigger an assessment. The cheap shape: peek at
    // the current state, then dispatch only when one of §2.1's three
    // conditions fires.
    const triggerInput = await (async (): Promise<AssessInput | null> => {
      if (!assessor) return null;

      const k = await store.getKey(key);
      const list = k
        ? await store.listAssessments({ key, limit: MAX_HISTORY_LIMIT, offset: 0 })
        : [];
      const now = new Date();
      const picked = pickValue({
        assessments: list,
        halflifeHours: k?.halflifeHours ?? null,
        threshold,
        now,
      });

      const ageExceeded = (() => {
        if (maxAgeHours === null) return false;
        if (!k?.lastAssessedAt) return true;
        return hoursBetween(k.lastAssessedAt, now) > maxAgeHours;
      })();

      const keyMissing = !k && !!promptParam;
      const belowThreshold = picked === null;

      if (!keyMissing && !belowThreshold && !ageExceeded) return null;

      // Pick a prompt: caller-provided wins, else the latest registered.
      let prompt = promptParam ?? null;
      if (!prompt) {
        const latest = await store.latestPrompt(key);
        prompt = latest?.prompt ?? null;
      }
      if (!prompt) return null;

      return {
        key,
        prompt,
        model: defaultModel,
        requestId: c.req.header("x-request-id"),
      };
    })();

    if (triggerInput) {
      if (sync) {
        await assessor!.assess(triggerInput);
      } else {
        setImmediate(() => {
          assessor!.assess(triggerInput).catch(() => {});
        });
      }
    }

    return c.json(await buildResponse());
  });

  // GET /api/lookup/:key/history
  app.get("/api/lookup/:key/history", async (c) => {
    const key = c.req.param("key");
    const limit = parsePositiveInt(c.req.query("limit"), DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT);
    const offset = parseNonNegativeInt(c.req.query("offset"), 0);
    const assessments = await store.listAssessments({ key, limit, offset });
    return c.json({
      key,
      assessments: assessments.map(assessmentToJson),
      limit,
      offset,
    });
  });

  // GET /api/lookup/:key/prompts
  app.get("/api/lookup/:key/prompts", async (c) => {
    const key = c.req.param("key");
    const prompts = await store.listPrompts(key);
    return c.json({
      key,
      prompts: prompts.map((p) => ({
        id: p.id,
        prompt: p.prompt,
        created_at: p.createdAt.toISOString(),
      })),
    });
  });

  // ---- Write routes (master key only in v1, §7) ----
  app.use("/api/lookup/:key", requireMaster);
  app.use("/api/lookup/:key/assess", requireMaster);
  app.use("/api/lookup/:key/assessments/*", requireMaster);

  // POST /api/lookup/:key — manual write
  app.post("/api/lookup/:key", async (c) => {
    const key = c.req.param("key");
    let body: { value?: string; confidence?: number; reasoning?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (typeof body.value !== "string" || body.value.length === 0) {
      return c.json({ error: "Body must include a string 'value'" }, 400);
    }
    const confidence = body.confidence ?? 1;
    if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
      return c.json({ error: "Confidence must be in [0,1]" }, 400);
    }

    const priorAssessments = await store.listAssessments({
      key,
      limit: MAX_HISTORY_LIMIT,
      offset: 0,
    });
    const priorValues = priorAssessments
      .filter((a) => !a.isOutlier)
      .map((a) => a.value);
    const isOutlier = detectNumericOutlier(body.value, priorValues);

    const assessment = await store.insertAssessment({
      key,
      value: body.value,
      confidence,
      source: "manual",
      reasoning: body.reasoning ?? null,
      isOutlier,
    });

    return c.json({ assessment: assessmentToJson(assessment) }, 201);
  });

  // PATCH /api/lookup/:key — update halflife / refresh_interval
  app.patch("/api/lookup/:key", async (c) => {
    const key = c.req.param("key");
    let body: { halflife_hours?: number | null; refresh_interval_hours?: number | null };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const update: { halflifeHours?: number | null; refreshIntervalHours?: number | null } = {};
    if ("halflife_hours" in body) update.halflifeHours = body.halflife_hours ?? null;
    if ("refresh_interval_hours" in body) update.refreshIntervalHours = body.refresh_interval_hours ?? null;

    let updated = await store.updateKey(key, update);
    if (!updated) {
      await store.upsertKey({
        key,
        halflifeHours: update.halflifeHours ?? null,
        refreshIntervalHours: update.refreshIntervalHours ?? null,
      });
      updated = await store.updateKey(key, update);
    }
    return c.json({ key: keyToJson(updated!) });
  });

  // PATCH /api/lookup/:key/assessments/:id — flag/unflag outlier (§4.3)
  app.patch("/api/lookup/:key/assessments/:id", async (c) => {
    const key = c.req.param("key");
    const id = c.req.param("id");
    let body: { is_outlier?: boolean };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (typeof body.is_outlier !== "boolean") {
      return c.json({ error: "Body must include a boolean 'is_outlier'" }, 400);
    }
    const updated = await store.flagAssessmentOutlier(key, id, body.is_outlier);
    if (!updated) return c.json({ error: "Assessment not found" }, 404);
    return c.json({ assessment: assessmentToJson(updated) });
  });

  // DELETE /api/lookup/:key
  app.delete("/api/lookup/:key", async (c) => {
    const key = c.req.param("key");
    const deleted = await store.deleteKey(key);
    if (!deleted) return c.json({ error: "Key not found" }, 404);
    return c.json({ deleted: true, key });
  });

  // POST /api/lookup/:key/assess
  app.post("/api/lookup/:key/assess", async (c) => {
    if (!assessor) {
      return c.json({ error: "Assessment pipeline not configured" }, 503);
    }
    const key = c.req.param("key");

    let body: { prompt?: string; model?: string } = {};
    try {
      const raw = await c.req.text();
      if (raw) body = JSON.parse(raw);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    let prompt = body.prompt ?? null;
    if (!prompt) {
      const latest = await store.latestPrompt(key);
      prompt = latest?.prompt ?? null;
    }
    if (!prompt) {
      return c.json({ error: "No prompt available for this key" }, 400);
    }

    const outcome = await assessor.assess({
      key,
      prompt,
      model: body.model ?? defaultModel,
      requestId: c.req.header("x-request-id"),
    });
    if (!outcome.ok) {
      return c.json({ error: outcome.error }, 502);
    }
    return c.json({ assessment: assessmentToJson(outcome.assessment) }, 201);
  });

  return app;
}
