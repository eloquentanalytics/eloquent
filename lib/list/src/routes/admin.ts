import { Hono } from "hono";
import { requireMaster } from "../middleware/require-master.js";
import type { ListStore } from "../lib/store.js";
import type { ItemStatus, PromptKind } from "../types.js";

interface ImportSeedItem {
  label: string;
  body?: string | null;
  source_url?: string | null;
  status?: ItemStatus;
  discovered_by_model?: string | null;
}

interface ImportList {
  slug: string;
  title: string;
  definition: string;
  discovery: string;
  dedup: string;
  removal: string;
  refresh_interval_hours?: number | null;
  removal_interval_hours?: number | null;
  items?: ImportSeedItem[];
}

const MAX_IMPORT_LISTS = 200;
const MAX_SEED_ITEMS_PER_LIST = 1000;
const PROMPT_KINDS: readonly PromptKind[] = [
  "definition",
  "discovery",
  "dedup",
  "removal",
];

/**
 * Admin routes. All gated by `requireMaster` (SPEC §8). Mirrors lookup's
 * admin shape:
 *   - POST /api/admin/import — bulk import lists with seed items.
 *   - GET  /api/admin/stats  — aggregate counters via store.getStats.
 *   - DELETE /api/list/:slug/feedback?before=<ts> — drop feedback
 *     events before a timestamp (SPEC §5.3, §9).
 */
export function createAdminRoutes(deps: { store: ListStore }): Hono {
  const { store } = deps;
  const app = new Hono();

  app.use("/api/admin/*", requireMaster);
  app.use("/api/list/:slug/feedback", requireMaster);

  // POST /api/admin/import — bulk import lists with seed items.
  app.post("/api/admin/import", async (c) => {
    let body: { lists?: ImportList[] };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (!Array.isArray(body.lists) || body.lists.length === 0) {
      return c.json({ error: "Body must include a non-empty 'lists' array" }, 400);
    }
    if (body.lists.length > MAX_IMPORT_LISTS) {
      return c.json(
        { error: `At most ${MAX_IMPORT_LISTS} lists per request` },
        400,
      );
    }

    let listsImported = 0;
    let itemsImported = 0;
    const errors: Array<{ slug: string; error: string }> = [];

    for (const entry of body.lists) {
      if (typeof entry.slug !== "string" || entry.slug.length === 0) {
        errors.push({ slug: String(entry.slug), error: "Missing or empty slug" });
        continue;
      }
      // Validate all four prompts up-front. Importing a list without one
      // of its prompts would leave the discovery → judge pipeline in an
      // unrunnable state on the next refresh.
      let missing: PromptKind | null = null;
      for (const kind of PROMPT_KINDS) {
        const v = entry[kind];
        if (typeof v !== "string" || v.trim().length === 0) {
          missing = kind;
          break;
        }
      }
      if (missing) {
        errors.push({ slug: entry.slug, error: `Missing prompt: ${missing}` });
        continue;
      }
      if (typeof entry.title !== "string" || entry.title.trim().length === 0) {
        errors.push({ slug: entry.slug, error: "Missing title" });
        continue;
      }

      const seedItems = entry.items ?? [];
      if (seedItems.length > MAX_SEED_ITEMS_PER_LIST) {
        errors.push({
          slug: entry.slug,
          error: `Per-list seed cap is ${MAX_SEED_ITEMS_PER_LIST} items`,
        });
        continue;
      }

      try {
        const existing = await store.getList(entry.slug);
        if (!existing) {
          await store.createList({
            slug: entry.slug,
            title: entry.title.trim(),
            definition: entry.definition,
            discovery: entry.discovery,
            dedup: entry.dedup,
            removal: entry.removal,
          });
        } else {
          // Refresh the four active prompts in place.
          await store.updateListPrompts(entry.slug, {
            definition: entry.definition,
            discovery: entry.discovery,
            dedup: entry.dedup,
            removal: entry.removal,
          });
        }

        if (
          entry.refresh_interval_hours !== undefined ||
          entry.removal_interval_hours !== undefined
        ) {
          await store.updateListSchedule(entry.slug, {
            refreshIntervalHours: entry.refresh_interval_hours ?? null,
            removalIntervalHours: entry.removal_interval_hours ?? null,
          });
        }

        listsImported += 1;

        for (const seed of seedItems) {
          if (typeof seed.label !== "string" || seed.label.length === 0) {
            errors.push({ slug: entry.slug, error: "seed item missing label" });
            continue;
          }
          const status: ItemStatus = seed.status ?? "confirmed";
          if (
            status !== "confirmed" &&
            status !== "pending" &&
            status !== "rejected" &&
            status !== "removed" &&
            status !== "duplicate"
          ) {
            errors.push({ slug: entry.slug, error: `invalid seed status: ${status}` });
            continue;
          }
          await store.insertItem({
            slug: entry.slug,
            label: seed.label,
            body: seed.body ?? null,
            sourceUrl: seed.source_url ?? null,
            status,
            discoveredByModel: seed.discovered_by_model ?? "import",
          });
          itemsImported += 1;
        }
      } catch (err) {
        errors.push({
          slug: entry.slug,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return c.json({
      lists_imported: listsImported,
      items_imported: itemsImported,
      errors,
    });
  });

  // GET /api/admin/stats — aggregate counters across the service.
  app.get("/api/admin/stats", async (c) => {
    const stats = await store.getStats();
    return c.json(stats);
  });

  // DELETE /api/list/:slug/feedback?before=<ts> — drop feedback events
  // before a given timestamp. The store doesn't currently expose a
  // typed purge helper, so this route is defensive: it parses the
  // timestamp, looks up the list, and reports whether the underlying
  // store has the capability. When the store grows a
  // `purgeFeedbackBefore` method this route binds to it directly.
  app.delete("/api/list/:slug/feedback", async (c) => {
    const slug = c.req.param("slug");
    const beforeParam = c.req.query("before");
    if (!beforeParam) {
      return c.json({ error: "Missing required ?before=<iso timestamp>" }, 400);
    }
    const before = new Date(beforeParam);
    if (Number.isNaN(before.getTime())) {
      return c.json({ error: "Invalid before timestamp" }, 400);
    }
    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const storeWithPurge = store as ListStore & {
      purgeFeedbackBefore?: (slug: string, before: Date) => Promise<number>;
    };
    if (typeof storeWithPurge.purgeFeedbackBefore !== "function") {
      return c.json(
        {
          error:
            "Feedback purge is not wired in this build — store.purgeFeedbackBefore is undefined",
        },
        501,
      );
    }
    const deleted = await storeWithPurge.purgeFeedbackBefore(slug, before);
    return c.json({ slug, before: before.toISOString(), deleted });
  });

  return app;
}
