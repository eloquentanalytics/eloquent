/**
 * Model catalog routes (SPEC §9.2–§9.4).
 *
 * GET /api/models          — list/filter models
 * GET /api/models/:id      — model detail
 * GET /api/models/:id/workers — worker routing
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../config.js";

export interface ModelRouteDeps {
  db: postgres.Sql;
}

export function createModelRoutes(deps: ModelRouteDeps): Hono {
  const { db } = deps;
  const app = new Hono();

  // GET /api/models (SPEC §9.2)
  app.get("/api/models", async (c) => {
    const publisher = c.req.query("publisher");
    const family = c.req.query("family");
    const usecase = c.req.query("usecase");
    const qualityTier = c.req.query("quality_tier");
    const license = c.req.query("license");
    const modality = c.req.query("modality");
    const capability = c.req.query("capability");
    const search = c.req.query("search");
    const currentOnly = c.req.query("current_only") !== "false";
    const activeOnly = c.req.query("active_only") !== "false";
    const limit = Math.min(
      Math.max(parseInt(c.req.query("limit") ?? String(DEFAULT_PAGE_SIZE), 10), 1),
      MAX_PAGE_SIZE,
    );
    const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10), 0);

    // Build dynamic query with filters
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (currentOnly) {
      conditions.push("s.is_current = true");
    }
    if (publisher) {
      conditions.push(`s.publisher_id = $${params.length + 1}`);
      params.push(publisher);
    }
    if (family) {
      conditions.push(`s.model_family_id = $${params.length + 1}`);
      params.push(family);
    }
    if (usecase) {
      conditions.push(`s.primary_usecase_id = $${params.length + 1}`);
      params.push(usecase);
    }
    if (qualityTier) {
      conditions.push(`s.quality_tier_id = $${params.length + 1}`);
      params.push(qualityTier);
    }
    if (license) {
      conditions.push(`s.license_id = $${params.length + 1}`);
      params.push(license);
    }
    if (modality) {
      conditions.push(`s.primary_modality_id = $${params.length + 1}`);
      params.push(modality);
    }

    // Use the tagged template for the base query
    const rows = await db`
      SELECT s.*
      FROM snapshots s
      WHERE s.is_current = ${currentOnly}
        ${publisher ? db`AND s.publisher_id = ${publisher}` : db``}
        ${family ? db`AND s.model_family_id = ${family}` : db``}
        ${usecase ? db`AND s.primary_usecase_id = ${usecase}` : db``}
        ${qualityTier ? db`AND s.quality_tier_id = ${qualityTier}` : db``}
        ${license ? db`AND s.license_id = ${license}` : db``}
        ${modality ? db`AND s.primary_modality_id = ${modality}` : db``}
      ORDER BY s.display_name ASC
      LIMIT ${limit}
      OFFSET ${offset}
    `;

    // Get total count
    const countRows = await db`
      SELECT count(*)::int as count
      FROM snapshots s
      WHERE s.is_current = ${currentOnly}
        ${publisher ? db`AND s.publisher_id = ${publisher}` : db``}
        ${family ? db`AND s.model_family_id = ${family}` : db``}
        ${usecase ? db`AND s.primary_usecase_id = ${usecase}` : db``}
        ${qualityTier ? db`AND s.quality_tier_id = ${qualityTier}` : db``}
        ${license ? db`AND s.license_id = ${license}` : db``}
        ${modality ? db`AND s.primary_modality_id = ${modality}` : db``}
    `;

    return c.json({
      count: countRows[0]?.count ?? 0,
      models: rows,
    });
  });

  // GET /api/models/:id (SPEC §9.3)
  app.get("/api/models/:id", async (c) => {
    const id = c.req.param("id");

    // Try snapshot first
    const snapshotRows = await db`
      SELECT * FROM snapshots WHERE id = ${id}
    `;
    if (snapshotRows.length > 0) {
      return c.json(snapshotRows[0]);
    }

    // Try alias
    const aliasRows = await db`
      SELECT s.*
      FROM model_aliases a
      JOIN snapshots s ON s.id = a.current_snapshot_id
      WHERE a.id = ${id} AND a.is_active = true
    `;
    if (aliasRows.length > 0) {
      return c.json(aliasRows[0]);
    }

    // Try variant
    const variantRows = await db`
      SELECT s.*
      FROM variants v
      JOIN snapshots s ON s.id = v.snapshot_id
      WHERE v.id = ${id} AND v.is_active = true
    `;
    if (variantRows.length > 0) {
      return c.json(variantRows[0]);
    }

    return c.json({ error: "Model not found" }, 404);
  });

  // GET /api/models/:id/workers (SPEC §9.4)
  app.get("/api/models/:id/workers", async (c) => {
    const modelId = c.req.param("id");

    const workers = await db`
      SELECT id, specialist_id, name, provider, model_patterns, capacity, status
      FROM workers
      WHERE status = 'active'
    `;

    // Filter workers whose model_patterns match the model ID
    const matching = workers.filter((w) => {
      const patterns = w.model_patterns as string[];
      return patterns.some((pattern) => {
        const regex = new RegExp("^" + pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*") + "$");
        return regex.test(modelId);
      });
    });

    return c.json({
      workers: matching.map((w) => ({
        id: w.id,
        specialist_id: w.specialist_id,
        name: w.name,
        provider: w.provider,
        capacity: w.capacity,
        status: w.status,
      })),
    });
  });

  return app;
}
