import type postgres from "postgres";
import type { Assessment, AssessmentSource, KeyRecord, PromptRecord } from "../types.js";
import type {
  CreateKeyInput,
  InsertAssessmentInput,
  KeyStore,
  ListHistoryInput,
  ListKeysInput,
  UpdateKeyInput,
} from "./store.js";

type KeyRow = {
  key: string;
  assessment_count: number;
  total_cost_usd: string;
  halflife_hours: number | null;
  last_assessed_at: Date | null;
  next_refresh_at: Date | null;
  refresh_interval_hours: number | null;
  created_at: Date;
  updated_at: Date;
};

type AssessmentRow = {
  id: string;
  key: string;
  value: string;
  confidence: string;
  source: AssessmentSource;
  model: string | null;
  prompt: string | null;
  prompt_hash: string | null;
  reasoning: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  latency_ms: number | null;
  is_outlier: boolean;
  assessed_at: Date;
  created_at: Date;
};

type PromptRow = {
  id: string;
  key: string;
  prompt: string;
  prompt_hash: string;
  created_at: Date;
};

function rowToKey(r: KeyRow): KeyRecord {
  return {
    key: r.key,
    assessmentCount: r.assessment_count,
    totalCostUsd: Number(r.total_cost_usd),
    halflifeHours: r.halflife_hours,
    lastAssessedAt: r.last_assessed_at,
    nextRefreshAt: r.next_refresh_at,
    refreshIntervalHours: r.refresh_interval_hours,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToAssessment(r: AssessmentRow): Assessment {
  return {
    id: r.id,
    key: r.key,
    value: r.value,
    confidence: Number(r.confidence),
    source: r.source,
    model: r.model,
    prompt: r.prompt,
    promptHash: r.prompt_hash,
    reasoning: r.reasoning,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costUsd: Number(r.cost_usd),
    latencyMs: r.latency_ms,
    isOutlier: r.is_outlier,
    assessedAt: r.assessed_at,
    createdAt: r.created_at,
  };
}

function rowToPrompt(r: PromptRow): PromptRecord {
  return {
    id: r.id,
    key: r.key,
    prompt: r.prompt,
    promptHash: r.prompt_hash,
    createdAt: r.created_at,
  };
}

// Escape LIKE metacharacters so a literal prefix matches literally.
// Order matters: escape backslash first, then % and _.
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createPostgresKeyStore(sql: postgres.Sql): KeyStore {
  return {
    async getKey(key) {
      const rows = await sql<KeyRow[]>`
        SELECT * FROM keys WHERE key = ${key} LIMIT 1
      `;
      return rows[0] ? rowToKey(rows[0]) : null;
    },

    async upsertKey(input: CreateKeyInput) {
      const rows = await sql<KeyRow[]>`
        INSERT INTO keys (key, halflife_hours, refresh_interval_hours)
        VALUES (
          ${input.key},
          ${input.halflifeHours ?? null},
          ${input.refreshIntervalHours ?? null}
        )
        ON CONFLICT (key) DO UPDATE
          SET updated_at = now()
        RETURNING *
      `;
      return rowToKey(rows[0]!);
    },

    async updateKey(key, input: UpdateKeyInput) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if ("halflifeHours" in input) {
        sets.push("halflife_hours");
        vals.push(input.halflifeHours);
      }
      if ("refreshIntervalHours" in input) {
        sets.push("refresh_interval_hours");
        vals.push(input.refreshIntervalHours);
      }
      if (sets.length === 0) {
        return (await this.getKey(key)) ?? null;
      }
      // Build SET clause via a small helper; postgres.js doesn't have a
      // first-class "update these columns dynamically" path that's both
      // type-safe and reads cleanly. Explicit branches cover all current
      // update shapes without dynamic SQL.
      //
      // next_refresh_at maintenance (option C / §3.1.1):
      //   - interval → null: clear next_refresh_at to NULL.
      //   - interval null→N or N→M: set next_refresh_at = now() + N hours.
      //   - no interval change: leave next_refresh_at untouched.
      let rows: KeyRow[];
      if ("halflifeHours" in input && "refreshIntervalHours" in input) {
        const newInterval = input.refreshIntervalHours ?? null;
        rows = await sql<KeyRow[]>`
          UPDATE keys
             SET halflife_hours = ${input.halflifeHours ?? null},
                 refresh_interval_hours = ${newInterval},
                 next_refresh_at = CASE
                   WHEN ${newInterval}::integer IS NULL THEN NULL
                   ELSE now() + (${newInterval}::text || ' hours')::interval
                 END,
                 updated_at = now()
           WHERE key = ${key}
          RETURNING *
        `;
      } else if ("halflifeHours" in input) {
        rows = await sql<KeyRow[]>`
          UPDATE keys
             SET halflife_hours = ${input.halflifeHours ?? null},
                 updated_at = now()
           WHERE key = ${key}
          RETURNING *
        `;
      } else {
        // Only refreshIntervalHours is being updated.
        const newInterval = input.refreshIntervalHours ?? null;
        rows = await sql<KeyRow[]>`
          UPDATE keys
             SET refresh_interval_hours = ${newInterval},
                 next_refresh_at = CASE
                   WHEN ${newInterval}::integer IS NULL THEN NULL
                   ELSE now() + (${newInterval}::text || ' hours')::interval
                 END,
                 updated_at = now()
           WHERE key = ${key}
          RETURNING *
        `;
      }
      return rows[0] ? rowToKey(rows[0]) : null;
    },

    async deleteKey(key) {
      const rows = await sql`DELETE FROM keys WHERE key = ${key} RETURNING key`;
      return rows.length > 0;
    },

    async listKeys(input: ListKeysInput) {
      const likePattern = input.prefix ? `${escapeLike(input.prefix)}%` : null;
      const stale = input.stale ?? false;
      const rows = await sql<KeyRow[]>`
        SELECT * FROM keys
         WHERE (${likePattern}::text IS NULL OR key LIKE ${likePattern} ESCAPE '\\')
           AND (${stale}::boolean = false OR (next_refresh_at IS NOT NULL AND next_refresh_at <= now()))
         ORDER BY key
         LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      return rows.map(rowToKey);
    },

    async listAssessments(input: ListHistoryInput) {
      const rows = await sql<AssessmentRow[]>`
        SELECT * FROM assessments
         WHERE key = ${input.key}
         ORDER BY assessed_at DESC
         LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      return rows.map(rowToAssessment);
    },

    async insertAssessment(input: InsertAssessmentInput) {
      // Run insert + key counter bump in a single transaction so the
      // denormalized counters stay coherent under concurrent writes.
      const inserted = await sql.begin(async (tx) => {
        await tx`
          INSERT INTO keys (key)
          VALUES (${input.key})
          ON CONFLICT (key) DO NOTHING
        `;

        const rows = await tx<AssessmentRow[]>`
          INSERT INTO assessments (
            key, value, confidence, source, model, prompt, prompt_hash,
            reasoning, input_tokens, output_tokens, cost_usd, latency_ms,
            is_outlier, assessed_at
          ) VALUES (
            ${input.key},
            ${input.value},
            ${input.confidence},
            ${input.source},
            ${input.model ?? null},
            ${input.prompt ?? null},
            ${input.promptHash ?? null},
            ${input.reasoning ?? null},
            ${input.inputTokens ?? 0},
            ${input.outputTokens ?? 0},
            ${input.costUsd ?? 0},
            ${input.latencyMs ?? null},
            ${input.isOutlier ?? false},
            ${input.assessedAt ?? new Date()}
          )
          RETURNING *
        `;

        const a = rows[0]!;
        await tx`
          UPDATE keys
             SET assessment_count = assessment_count + 1,
                 total_cost_usd = total_cost_usd + ${input.costUsd ?? 0},
                 last_assessed_at = GREATEST(COALESCE(last_assessed_at, ${a.assessed_at}), ${a.assessed_at}),
                 next_refresh_at = CASE
                   WHEN refresh_interval_hours IS NULL THEN next_refresh_at
                   ELSE ${a.assessed_at}::timestamptz + (refresh_interval_hours::text || ' hours')::interval
                 END,
                 updated_at = now()
           WHERE key = ${input.key}
        `;
        return a;
      });
      return rowToAssessment(inserted);
    },

    async flagAssessmentOutlier(key, id, isOutlier) {
      const rows = await sql<AssessmentRow[]>`
        UPDATE assessments
           SET is_outlier = ${isOutlier}
         WHERE id = ${id} AND key = ${key}
        RETURNING *
      `;
      return rows[0] ? rowToAssessment(rows[0]) : null;
    },

    async listPrompts(key) {
      const rows = await sql<PromptRow[]>`
        SELECT * FROM prompts
         WHERE key = ${key}
         ORDER BY created_at DESC
      `;
      return rows.map(rowToPrompt);
    },

    async latestPrompt(key) {
      const rows = await sql<PromptRow[]>`
        SELECT * FROM prompts
         WHERE key = ${key}
         ORDER BY created_at DESC
         LIMIT 1
      `;
      return rows[0] ? rowToPrompt(rows[0]) : null;
    },

    async findDueKeys(now, limit) {
      const rows = await sql<Array<{ key: string; latest_prompt: string | null }>>`
        SELECT k.key,
               (SELECT prompt FROM prompts p
                 WHERE p.key = k.key
                 ORDER BY created_at DESC LIMIT 1) AS latest_prompt
          FROM keys k
         WHERE k.next_refresh_at IS NOT NULL
           AND k.refresh_interval_hours IS NOT NULL
           AND k.next_refresh_at <= ${now}
         ORDER BY k.next_refresh_at
         LIMIT ${limit}
      `;
      return rows.map((r) => ({ key: r.key, latestPrompt: r.latest_prompt }));
    },

    async bumpNextRefreshSkipped(key, now) {
      await sql`
        UPDATE keys
           SET next_refresh_at = CASE
             WHEN refresh_interval_hours IS NULL THEN next_refresh_at
             ELSE ${now}::timestamptz + (refresh_interval_hours::text || ' hours')::interval
           END,
               updated_at = now()
         WHERE key = ${key}
      `;
    },

    async getStats(now) {
      const [k] = await sql<Array<{ count: string }>>`SELECT COUNT(*)::text AS count FROM keys`;
      const [a] = await sql<Array<{ count: string; sum: string | null }>>`
        SELECT COUNT(*)::text AS count, COALESCE(SUM(cost_usd), 0)::text AS sum FROM assessments
      `;
      const sourceRows = await sql<Array<{ source: string; count: string }>>`
        SELECT source, COUNT(*)::text AS count FROM assessments GROUP BY source
      `;
      const [stale] = await sql<Array<{ count: string }>>`
        SELECT COUNT(*)::text AS count FROM keys
         WHERE next_refresh_at IS NOT NULL AND next_refresh_at <= ${now}
      `;
      const sources = { llm: 0, manual: 0, import: 0 };
      for (const r of sourceRows) {
        if (r.source === "llm" || r.source === "manual" || r.source === "import") {
          sources[r.source] = Number(r.count);
        }
      }
      return {
        key_count: Number(k!.count),
        assessment_count: Number(a!.count),
        total_cost_usd: Number(a!.sum ?? 0),
        stale_key_count: Number(stale!.count),
        sources,
      };
    },

    async recordPrompt(key, prompt, promptHash) {
      // ON CONFLICT keeps the original row (it's the unique prompt for
      // this key by hash). Returning that row lets the caller treat
      // "new" and "duplicate" identically.
      const rows = await sql<PromptRow[]>`
        WITH ensured_key AS (
          INSERT INTO keys (key)
          VALUES (${key})
          ON CONFLICT (key) DO NOTHING
          RETURNING key
        ), inserted AS (
          INSERT INTO prompts (key, prompt, prompt_hash)
          VALUES (${key}, ${prompt}, ${promptHash})
          ON CONFLICT (key, prompt_hash) DO NOTHING
          RETURNING *
        )
        SELECT * FROM inserted
        UNION ALL
        SELECT * FROM prompts
         WHERE key = ${key} AND prompt_hash = ${promptHash}
        LIMIT 1
      `;
      return rowToPrompt(rows[0]!);
    },
  };
}
