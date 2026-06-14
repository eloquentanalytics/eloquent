import { Hono } from "hono";
import { requireMaster } from "../middleware/auth.js";
import type { KeyStore } from "../lib/store.js";
import { detectNumericOutlier } from "../outliers.js";

export interface AdminRouteDeps {
  store: KeyStore;
}

interface ImportAssessment {
  value: string;
  confidence?: number;
  source?: "llm" | "manual" | "import";
  model?: string | null;
  reasoning?: string | null;
  assessed_at?: string;
}

interface ImportItem {
  key: string;
  halflife_hours?: number | null;
  refresh_interval_hours?: number | null;
  assessments?: ImportAssessment[];
}

const MAX_IMPORT_ITEMS = 1000;
const MAX_ASSESSMENTS_PER_ITEM = 100;

export function createAdminRoutes(deps: AdminRouteDeps): Hono {
  const { store } = deps;
  const app = new Hono();

  app.use("/api/admin/*", requireMaster);

  // POST /api/admin/import — bulk import keys + their initial assessments.
  // Each item upserts the key's metadata (halflife, refresh interval) and
  // appends any supplied assessments. Idempotent on prompt by hash; not
  // idempotent on assessments (callers should de-dup on their side or
  // ship into a clean key).
  app.post("/api/admin/import", async (c) => {
    let body: { items?: ImportItem[] };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return c.json({ error: "Body must include a non-empty 'items' array" }, 400);
    }
    if (body.items.length > MAX_IMPORT_ITEMS) {
      return c.json({ error: `At most ${MAX_IMPORT_ITEMS} items per request` }, 400);
    }

    let keysImported = 0;
    let assessmentsImported = 0;
    const errors: Array<{ key: string; error: string }> = [];

    for (const item of body.items) {
      if (typeof item.key !== "string" || item.key.length === 0) {
        errors.push({ key: String(item.key), error: "Missing or empty key" });
        continue;
      }
      try {
        await store.upsertKey({
          key: item.key,
          halflifeHours: item.halflife_hours ?? null,
          refreshIntervalHours: item.refresh_interval_hours ?? null,
        });
        keysImported += 1;

        const list = item.assessments ?? [];
        if (list.length > MAX_ASSESSMENTS_PER_ITEM) {
          errors.push({
            key: item.key,
            error: `Per-key cap is ${MAX_ASSESSMENTS_PER_ITEM} assessments`,
          });
          continue;
        }
        for (const a of list) {
          if (typeof a.value !== "string" || a.value.length === 0) {
            errors.push({ key: item.key, error: "assessment missing value" });
            continue;
          }
          const confidence = a.confidence ?? 1;
          if (confidence < 0 || confidence > 1) {
            errors.push({ key: item.key, error: "assessment confidence out of [0,1]" });
            continue;
          }
          const source = a.source ?? "import";
          const assessedAt = a.assessed_at ? new Date(a.assessed_at) : undefined;
          if (assessedAt && Number.isNaN(assessedAt.getTime())) {
            errors.push({ key: item.key, error: "invalid assessed_at" });
            continue;
          }
          const prior = await store.listAssessments({ key: item.key, limit: 100, offset: 0 });
          const priorValues = prior.filter((p) => !p.isOutlier).map((p) => p.value);
          const isOutlier = detectNumericOutlier(a.value, priorValues);
          await store.insertAssessment({
            key: item.key,
            value: a.value,
            confidence,
            source,
            model: a.model ?? null,
            reasoning: a.reasoning ?? null,
            assessedAt,
            isOutlier,
          });
          assessmentsImported += 1;
        }
      } catch (err) {
        errors.push({
          key: item.key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return c.json({
      keys_imported: keysImported,
      assessments_imported: assessmentsImported,
      errors,
    });
  });

  // GET /api/admin/stats — aggregate counters.
  app.get("/api/admin/stats", async (c) => {
    const stats = await store.getStats(new Date());
    return c.json(stats);
  });

  return app;
}
