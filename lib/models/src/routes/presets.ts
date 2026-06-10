/**
 * Preset routes (SPEC §9.5–§9.6).
 *
 * GET /api/presets        — list all preset groups with model counts
 * GET /api/presets/:name  — resolve a preset to a filtered model list
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { PRESET_TARGET_SIZE } from "../config.js";
import { PRESET_GROUPS, applyCriteria, parsePresetToCriteria, discoverTags } from "../lib/presets.js";

export interface PresetRouteDeps {
  db: postgres.Sql;
}

export function createPresetRoutes(deps: PresetRouteDeps): Hono {
  const { db } = deps;
  const app = new Hono();

  // GET /api/presets (SPEC §9.5)
  app.get("/api/presets", async (c) => {
    // Fetch all current, chat-capable models
    const models = await db`
      SELECT * FROM snapshots
      WHERE is_current = true
        AND primary_usecase_id != 'image_generation'
    `;

    const groups: Record<string, { description: string; model_count: number }> = {};
    for (const [name, group] of Object.entries(PRESET_GROUPS)) {
      const matched = applyCriteria(models as any[], group.criteria);
      groups[name] = {
        description: group.description,
        model_count: matched.length,
      };
    }

    const tagCategories = discoverTags(models as any[]);

    return c.json({ groups, tag_categories: tagCategories });
  });

  // GET /api/presets/:name (SPEC §9.6)
  app.get("/api/presets/:name", async (c) => {
    const name = c.req.param("name");

    let criteria;
    try {
      criteria = parsePresetToCriteria(name);
    } catch {
      return c.json({ error: `Invalid preset: ${name}` }, 400);
    }

    const models = await db`
      SELECT * FROM snapshots
      WHERE is_current = true
        AND primary_usecase_id != 'image_generation'
    `;

    const matched = applyCriteria(models as any[], criteria);

    const group = PRESET_GROUPS[name];
    return c.json({
      preset: name,
      description: group?.description ?? `Ad-hoc query: ${name}`,
      criteria,
      model_count: matched.length,
      models: matched.map((m: any) => ({
        id: m.id,
        alias: m.canonical_snapshot_name,
        publisher: m.publisher_id,
        tags: m.tags,
      })),
    });
  });

  return app;
}
