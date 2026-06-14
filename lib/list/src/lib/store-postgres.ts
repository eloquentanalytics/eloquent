import type postgres from "postgres";
import type {
  CandidateRecord,
  DedupDecision,
  FeedbackEventRecord,
  FeedbackVerdict,
  ItemRecord,
  ItemStatus,
  JudgeDecision,
  ListRecord,
  PromptKind,
  PromptRevisionRecord,
  RunRecord,
  RunTrigger,
  VoteRecord,
} from "../types.js";
import type {
  CompleteRunInput,
  CreateListInput,
  DedupPrefilterRow,
  FeedbackWithItem,
  InsertCandidateInput,
  InsertFeedbackInput,
  InsertItemInput,
  InsertPromptRevisionInput,
  InsertRunInput,
  InsertVoteInput,
  ListItemsInput,
  ListListsInput,
  ListRunsInput,
  ListStats,
  ListStore,
  UpdateItemStatusOpts,
  UpdateListScheduleInput,
} from "./store.js";

type ListRow = {
  slug: string;
  title: string;
  active_definition_id: string | null;
  active_discovery_id: string | null;
  active_dedup_id: string | null;
  active_removal_id: string | null;
  confirmed_count: number;
  pending_count: number;
  rejected_count: number;
  total_cost_usd: string;
  last_refreshed_at: Date | null;
  next_refresh_at: Date | null;
  refresh_interval_hours: number | null;
  removal_interval_hours: number | null;
  created_at: Date;
  updated_at: Date;
};

type ItemRow = {
  id: string;
  slug: string;
  canonical_id: string;
  label: string;
  body: string | null;
  source_url: string | null;
  status: ItemStatus;
  discovered_by_model: string | null;
  discovery_run_id: string | null;
  duplicate_of: string | null;
  last_checked_at: Date | null;
  created_at: Date;
};

type CandidateRow = {
  id: string;
  slug: string;
  run_id: string;
  label: string;
  body: string | null;
  source_url: string | null;
  discovered_by_model: string;
  normalized_key: string;
  dedup_decision: DedupDecision | null;
  dedup_matched_item_id: string | null;
  dedup_reasoning: string | null;
  judge_decision: JudgeDecision | null;
  judge_yes_count: number;
  judge_no_count: number;
  judge_avg_confidence: string | null;
  promoted_item_id: string | null;
  created_at: Date;
};

type VoteRow = {
  id: string;
  candidate_id: string;
  model: string;
  verdict: "yes" | "no" | "abstain";
  confidence: string;
  reasoning: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  latency_ms: number | null;
  created_at: Date;
};

type PromptRevisionRow = {
  id: string;
  slug: string;
  kind: PromptKind;
  prompt: string;
  prompt_hash: string;
  created_at: Date;
};

type FeedbackRow = {
  id: string;
  slug: string;
  item_id: string;
  verdict: FeedbackVerdict;
  reason: string | null;
  previously_confirmed: boolean;
  created_at: Date;
};

type RunRow = {
  id: string;
  slug: string;
  trigger: RunTrigger;
  started_at: Date;
  completed_at: Date | null;
  discovered: number;
  deduped: number;
  judged_accepted: number;
  judged_pending: number;
  judged_rejected: number;
  removed: number;
  cost_usd: string;
  error: string | null;
};

function rowToList(r: ListRow): ListRecord {
  return {
    slug: r.slug,
    title: r.title,
    activeDefinitionId: r.active_definition_id,
    activeDiscoveryId: r.active_discovery_id,
    activeDedupId: r.active_dedup_id,
    activeRemovalId: r.active_removal_id,
    confirmedCount: r.confirmed_count,
    pendingCount: r.pending_count,
    rejectedCount: r.rejected_count,
    totalCostUsd: Number(r.total_cost_usd),
    lastRefreshedAt: r.last_refreshed_at,
    nextRefreshAt: r.next_refresh_at,
    refreshIntervalHours: r.refresh_interval_hours,
    removalIntervalHours: r.removal_interval_hours,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToItem(r: ItemRow): ItemRecord {
  return {
    id: r.id,
    slug: r.slug,
    canonicalId: r.canonical_id,
    label: r.label,
    body: r.body,
    sourceUrl: r.source_url,
    status: r.status,
    discoveredByModel: r.discovered_by_model,
    discoveryRunId: r.discovery_run_id,
    duplicateOf: r.duplicate_of,
    lastCheckedAt: r.last_checked_at ?? null,
    createdAt: r.created_at,
  };
}

function rowToCandidate(r: CandidateRow): CandidateRecord {
  return {
    id: r.id,
    slug: r.slug,
    runId: r.run_id,
    label: r.label,
    body: r.body,
    sourceUrl: r.source_url,
    discoveredByModel: r.discovered_by_model,
    normalizedKey: r.normalized_key,
    dedupDecision: r.dedup_decision,
    dedupMatchedItemId: r.dedup_matched_item_id,
    dedupReasoning: r.dedup_reasoning,
    judgeDecision: r.judge_decision,
    judgeYesCount: r.judge_yes_count,
    judgeNoCount: r.judge_no_count,
    judgeAvgConfidence:
      r.judge_avg_confidence === null ? null : Number(r.judge_avg_confidence),
    promotedItemId: r.promoted_item_id,
    createdAt: r.created_at,
  };
}

function rowToVote(r: VoteRow): VoteRecord {
  return {
    id: r.id,
    candidateId: r.candidate_id,
    model: r.model,
    verdict: r.verdict,
    confidence: Number(r.confidence),
    reasoning: r.reasoning,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costUsd: Number(r.cost_usd),
    latencyMs: r.latency_ms,
    createdAt: r.created_at,
  };
}

function rowToPromptRevision(r: PromptRevisionRow): PromptRevisionRecord {
  return {
    id: r.id,
    slug: r.slug,
    kind: r.kind,
    prompt: r.prompt,
    promptHash: r.prompt_hash,
    createdAt: r.created_at,
  };
}

function rowToFeedback(r: FeedbackRow): FeedbackEventRecord {
  return {
    id: r.id,
    slug: r.slug,
    itemId: r.item_id,
    verdict: r.verdict,
    reason: r.reason,
    previouslyConfirmed: r.previously_confirmed,
    createdAt: r.created_at,
  };
}

function rowToRun(r: RunRow): RunRecord {
  return {
    id: r.id,
    slug: r.slug,
    trigger: r.trigger,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    discovered: r.discovered,
    deduped: r.deduped,
    judgedAccepted: r.judged_accepted,
    judgedPending: r.judged_pending,
    judgedRejected: r.judged_rejected,
    removed: r.removed,
    costUsd: Number(r.cost_usd),
    error: r.error,
  };
}

/**
 * Map an `ItemStatus` to the lists counter column it bumps. Returns null
 * for statuses that don't move any of the three denormalized counters
 * (`removed`, `duplicate`) — those statuses transition a `confirmed`
 * count down but never bump a positive counter.
 */
function counterColumnFor(status: ItemStatus): "confirmed_count" | "pending_count" | "rejected_count" | null {
  if (status === "confirmed") return "confirmed_count";
  if (status === "pending") return "pending_count";
  if (status === "rejected") return "rejected_count";
  return null;
}

/**
 * Hash all prompts up-front so the transaction body is straight SQL.
 * SHA-256 is the spec's canonical hash for `prompt_revisions.prompt_hash`.
 */
async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const PROMPT_KINDS: readonly PromptKind[] = ["definition", "discovery", "dedup", "removal"];

export function createPostgresListStore(sql: postgres.Sql): ListStore {
  return {
    // ─── Lists ──────────────────────────────────────────────────────────

    async getList(slug) {
      const rows = await sql<ListRow[]>`
        SELECT * FROM lists WHERE slug = ${slug} LIMIT 1
      `;
      return rows[0] ? rowToList(rows[0]) : null;
    },

    async createList(input: CreateListInput) {
      const hashes = {
        definition: await sha256Hex(input.definition),
        discovery: await sha256Hex(input.discovery),
        dedup: await sha256Hex(input.dedup),
        removal: await sha256Hex(input.removal),
      };

      const created = await sql.begin(async (tx) => {
        await tx`
          INSERT INTO lists (slug, title)
          VALUES (${input.slug}, ${input.title})
        `;

        const [defRow] = await tx<PromptRevisionRow[]>`
          INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
          VALUES (${input.slug}, 'definition', ${input.definition}, ${hashes.definition})
          RETURNING *
        `;
        const [discRow] = await tx<PromptRevisionRow[]>`
          INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
          VALUES (${input.slug}, 'discovery', ${input.discovery}, ${hashes.discovery})
          RETURNING *
        `;
        const [dedupRow] = await tx<PromptRevisionRow[]>`
          INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
          VALUES (${input.slug}, 'dedup', ${input.dedup}, ${hashes.dedup})
          RETURNING *
        `;
        const [remRow] = await tx<PromptRevisionRow[]>`
          INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
          VALUES (${input.slug}, 'removal', ${input.removal}, ${hashes.removal})
          RETURNING *
        `;

        const [listRow] = await tx<ListRow[]>`
          UPDATE lists
             SET active_definition_id = ${defRow!.id},
                 active_discovery_id  = ${discRow!.id},
                 active_dedup_id      = ${dedupRow!.id},
                 active_removal_id    = ${remRow!.id},
                 updated_at           = now()
           WHERE slug = ${input.slug}
          RETURNING *
        `;
        return listRow!;
      });

      return rowToList(created);
    },

    async updateListPrompts(slug, prompts) {
      // Hash everything outside the transaction so the tx body is purely
      // database work.
      const provided: Array<{ kind: PromptKind; prompt: string; hash: string }> = [];
      for (const kind of PROMPT_KINDS) {
        const prompt = prompts[kind];
        if (prompt === undefined) continue;
        provided.push({ kind, prompt, hash: await sha256Hex(prompt) });
      }

      if (provided.length === 0) {
        return (await this.getList(slug)) ?? null;
      }

      const updated = await sql.begin(async (tx) => {
        const existing = await tx<ListRow[]>`
          SELECT * FROM lists WHERE slug = ${slug} LIMIT 1
        `;
        if (!existing[0]) return null;

        for (const p of provided) {
          // Dedup-on-hash: reuse a prior revision row if one exists.
          let revisionId: string;
          const hit = await tx<Array<{ id: string }>>`
            SELECT id FROM prompt_revisions
             WHERE slug = ${slug}
               AND kind = ${p.kind}
               AND prompt_hash = ${p.hash}
             LIMIT 1
          `;
          if (hit[0]) {
            revisionId = hit[0].id;
          } else {
            const inserted = await tx<Array<{ id: string }>>`
              INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
              VALUES (${slug}, ${p.kind}, ${p.prompt}, ${p.hash})
              RETURNING id
            `;
            revisionId = inserted[0]!.id;
          }

          // Repoint the matching active_*_id column. Four explicit
          // branches because postgres-js doesn't take a column name as a
          // template placeholder.
          if (p.kind === "definition") {
            await tx`
              UPDATE lists
                 SET active_definition_id = ${revisionId}, updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (p.kind === "discovery") {
            await tx`
              UPDATE lists
                 SET active_discovery_id = ${revisionId}, updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (p.kind === "dedup") {
            await tx`
              UPDATE lists
                 SET active_dedup_id = ${revisionId}, updated_at = now()
               WHERE slug = ${slug}
            `;
          } else {
            await tx`
              UPDATE lists
                 SET active_removal_id = ${revisionId}, updated_at = now()
               WHERE slug = ${slug}
            `;
          }
        }

        const after = await tx<ListRow[]>`
          SELECT * FROM lists WHERE slug = ${slug} LIMIT 1
        `;
        return after[0] ?? null;
      });

      return updated ? rowToList(updated) : null;
    },

    async updateListSchedule(slug, input: UpdateListScheduleInput) {
      // Hand-rolled branches for each combination so partial updates only
      // touch the columns the caller actually passed.
      const hasRefresh = "refreshIntervalHours" in input;
      const hasRemoval = "removalIntervalHours" in input;
      const hasNext = "nextRefreshAt" in input;

      if (!hasRefresh && !hasRemoval && !hasNext) {
        return (await this.getList(slug)) ?? null;
      }

      let rows: ListRow[];
      if (hasRefresh && hasRemoval && hasNext) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET refresh_interval_hours = ${input.refreshIntervalHours ?? null},
                 removal_interval_hours = ${input.removalIntervalHours ?? null},
                 next_refresh_at        = ${input.nextRefreshAt ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else if (hasRefresh && hasRemoval) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET refresh_interval_hours = ${input.refreshIntervalHours ?? null},
                 removal_interval_hours = ${input.removalIntervalHours ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else if (hasRefresh && hasNext) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET refresh_interval_hours = ${input.refreshIntervalHours ?? null},
                 next_refresh_at        = ${input.nextRefreshAt ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else if (hasRemoval && hasNext) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET removal_interval_hours = ${input.removalIntervalHours ?? null},
                 next_refresh_at        = ${input.nextRefreshAt ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else if (hasRefresh) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET refresh_interval_hours = ${input.refreshIntervalHours ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else if (hasRemoval) {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET removal_interval_hours = ${input.removalIntervalHours ?? null},
                 updated_at             = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      } else {
        rows = await sql<ListRow[]>`
          UPDATE lists
             SET next_refresh_at = ${input.nextRefreshAt ?? null},
                 updated_at      = now()
           WHERE slug = ${slug}
          RETURNING *
        `;
      }
      return rows[0] ? rowToList(rows[0]) : null;
    },

    async deleteList(slug) {
      const rows = await sql`DELETE FROM lists WHERE slug = ${slug} RETURNING slug`;
      return rows.length > 0;
    },

    async listLists(input: ListListsInput) {
      const rows = await sql<ListRow[]>`
        SELECT * FROM lists
         ORDER BY slug
         LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      return rows.map(rowToList);
    },

    // ─── Items ──────────────────────────────────────────────────────────

    async listItems(input: ListItemsInput) {
      // SPEC §3.2.1: reduce to newest row per canonical_id first, then
      // filter by status on the reduced set. A bare WHERE slug=$ AND
      // status=$ query is incorrect — it exposes stale rows from prior
      // status transitions for the same canonical_id.
      //
      // Pattern mirrors listConfirmedForDedup / listConfirmedForRemovalSweep.
      // Branch on status=all vs status filter, and since vs no-since, to
      // keep each variant a single static SQL string with bound params.
      const status = input.status ?? "confirmed";
      const since = input.since ?? null;

      let rows: ItemRow[];
      if (status === "all" && since === null) {
        rows = await sql<ItemRow[]>`
          SELECT * FROM (
            SELECT DISTINCT ON (canonical_id) *
              FROM items
             WHERE slug = ${input.slug}
             ORDER BY canonical_id, created_at DESC, id DESC
          ) latest
           ORDER BY created_at DESC
           LIMIT ${input.limit} OFFSET ${input.offset}
        `;
      } else if (status === "all") {
        rows = await sql<ItemRow[]>`
          SELECT * FROM (
            SELECT DISTINCT ON (canonical_id) *
              FROM items
             WHERE slug = ${input.slug}
             ORDER BY canonical_id, created_at DESC, id DESC
          ) latest
           WHERE created_at > ${since!}
           ORDER BY created_at DESC
           LIMIT ${input.limit} OFFSET ${input.offset}
        `;
      } else if (since === null) {
        rows = await sql<ItemRow[]>`
          SELECT * FROM (
            SELECT DISTINCT ON (canonical_id) *
              FROM items
             WHERE slug = ${input.slug}
             ORDER BY canonical_id, created_at DESC, id DESC
          ) latest
           WHERE status = ${status}
           ORDER BY created_at DESC
           LIMIT ${input.limit} OFFSET ${input.offset}
        `;
      } else {
        rows = await sql<ItemRow[]>`
          SELECT * FROM (
            SELECT DISTINCT ON (canonical_id) *
              FROM items
             WHERE slug = ${input.slug}
             ORDER BY canonical_id, created_at DESC, id DESC
          ) latest
           WHERE status = ${status}
             AND created_at > ${since}
           ORDER BY created_at DESC
           LIMIT ${input.limit} OFFSET ${input.offset}
        `;
      }
      return rows.map(rowToItem);
    },

    async insertItem(input: InsertItemInput) {
      // Insert + counter bump in one transaction so a crash mid-way
      // doesn't leave the denormalized count drifted from reality.
      const inserted = await sql.begin(async (tx) => {
        const canonicalRows = input.canonicalId
          ? [{ id: input.canonicalId }]
          : await tx<Array<{ id: string }>>`SELECT gen_random_uuid() AS id`;
        const canonicalId = canonicalRows[0]!.id;

        const rows = await tx<ItemRow[]>`
          INSERT INTO items (
            slug, canonical_id, label, body, source_url, status,
            discovered_by_model, discovery_run_id, duplicate_of
          ) VALUES (
            ${input.slug},
            ${canonicalId},
            ${input.label},
            ${input.body ?? null},
            ${input.sourceUrl ?? null},
            ${input.status},
            ${input.discoveredByModel ?? null},
            ${input.discoveryRunId ?? null},
            ${input.duplicateOf ?? null}
          )
          RETURNING *
        `;

        const counter = counterColumnFor(input.status);
        if (counter === "confirmed_count") {
          await tx`
            UPDATE lists
               SET confirmed_count = confirmed_count + 1, updated_at = now()
             WHERE slug = ${input.slug}
          `;
        } else if (counter === "pending_count") {
          await tx`
            UPDATE lists
               SET pending_count = pending_count + 1, updated_at = now()
             WHERE slug = ${input.slug}
          `;
        } else if (counter === "rejected_count") {
          await tx`
            UPDATE lists
               SET rejected_count = rejected_count + 1, updated_at = now()
             WHERE slug = ${input.slug}
          `;
        }
        return rows[0]!;
      });
      return rowToItem(inserted);
    },

    async getItem(slug, id) {
      const rows = await sql<ItemRow[]>`
        SELECT * FROM items WHERE slug = ${slug} AND id = ${id} LIMIT 1
      `;
      return rows[0] ? rowToItem(rows[0]) : null;
    },

    async updateItemStatus(slug, id, status, opts?: UpdateItemStatusOpts) {
      // Append-only: find the named row, look up the newest row sharing
      // its canonical_id (which carries the live status), insert a new
      // row with the new status, and shift the counters atomically.
      const updated = await sql.begin(async (tx) => {
        const targetRows = await tx<ItemRow[]>`
          SELECT * FROM items
           WHERE slug = ${slug} AND id = ${id}
           LIMIT 1
        `;
        const target = targetRows[0];
        if (!target) return null;

        const latestRows = await tx<ItemRow[]>`
          SELECT * FROM items
           WHERE canonical_id = ${target.canonical_id}
           ORDER BY created_at DESC, id DESC
           LIMIT 1
        `;
        const latest = latestRows[0] ?? target;

        const inserted = await tx<ItemRow[]>`
          INSERT INTO items (
            slug, canonical_id, label, body, source_url, status,
            discovered_by_model, discovery_run_id, duplicate_of
          ) VALUES (
            ${latest.slug},
            ${latest.canonical_id},
            ${latest.label},
            ${latest.body},
            ${latest.source_url},
            ${status},
            ${latest.discovered_by_model},
            ${latest.discovery_run_id},
            ${opts?.duplicateOf ?? latest.duplicate_of}
          )
          RETURNING *
        `;

        // Adjust counters: decrement the column the previous status was
        // contributing to (if any), increment the new column (if any),
        // floored at zero on the decrement side.
        const prev = counterColumnFor(latest.status);
        const next = counterColumnFor(status);
        if (prev !== next) {
          if (prev === "confirmed_count") {
            await tx`
              UPDATE lists
                 SET confirmed_count = GREATEST(confirmed_count - 1, 0),
                     updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (prev === "pending_count") {
            await tx`
              UPDATE lists
                 SET pending_count = GREATEST(pending_count - 1, 0),
                     updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (prev === "rejected_count") {
            await tx`
              UPDATE lists
                 SET rejected_count = GREATEST(rejected_count - 1, 0),
                     updated_at = now()
               WHERE slug = ${slug}
            `;
          }
          if (next === "confirmed_count") {
            await tx`
              UPDATE lists
                 SET confirmed_count = confirmed_count + 1, updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (next === "pending_count") {
            await tx`
              UPDATE lists
                 SET pending_count = pending_count + 1, updated_at = now()
               WHERE slug = ${slug}
            `;
          } else if (next === "rejected_count") {
            await tx`
              UPDATE lists
                 SET rejected_count = rejected_count + 1, updated_at = now()
               WHERE slug = ${slug}
            `;
          }
        }

        return inserted[0]!;
      });

      return updated ? rowToItem(updated) : null;
    },

    async listConfirmedForDedup(slug, limit) {
      // Newest confirmed row per canonical_id, then keep only rows whose
      // current state is still 'confirmed'. DISTINCT ON gives us the
      // newest per canonical in one pass.
      const rows = await sql<Array<{ id: string; label: string; source_url: string | null }>>`
        SELECT id, label, source_url FROM (
          SELECT DISTINCT ON (canonical_id)
                 id, label, source_url, status, created_at
            FROM items
           WHERE slug = ${slug}
           ORDER BY canonical_id, created_at DESC, id DESC
        ) latest
         WHERE status = 'confirmed'
         ORDER BY created_at DESC
         LIMIT ${limit}
      `;
      return rows.map(
        (r): DedupPrefilterRow => ({ id: r.id, label: r.label, sourceUrl: r.source_url }),
      );
    },

    async listConfirmedForRemovalSweep(slug, limit) {
      // DISTINCT ON reduces to newest row per canonical_id, then we
      // filter to confirmed and order by last_checked_at ASC NULLS FIRST
      // (§4.4): never-checked items (NULL) come first, then the
      // least-recently-checked. This rotates through ALL confirmed items
      // over successive sweeps so no item is starved.
      //
      // Pre-fix this was ORDER BY created_at ASC, which re-checked the
      // same oldest-by-insertion rows every sweep once the list exceeded
      // LIST_REMOVAL_BATCH_SIZE — a starvation bug (list D8).
      const rows = await sql<ItemRow[]>`
        SELECT * FROM (
          SELECT DISTINCT ON (canonical_id) *
            FROM items
           WHERE slug = ${slug}
           ORDER BY canonical_id, created_at DESC, id DESC
        ) latest
         WHERE status = 'confirmed'
         ORDER BY last_checked_at ASC NULLS FIRST
         LIMIT ${limit}
      `;
      return rows.map(rowToItem);
    },

    async stampRemovalSweepChecked(slug, itemIds, now) {
      // Mark the latest confirmed row for each item id as having been
      // examined by the sweep at `now`. This moves the items to the back
      // of the rotation queue: subsequent sweeps order by
      // last_checked_at ASC NULLS FIRST, so items stamped here are only
      // re-visited after all un-checked (NULL) and less-recently-checked
      // items have had a turn.
      //
      // We stamp the specific rows returned by listConfirmedForRemovalSweep
      // — those are the latest rows per canonical_id for this slug — so
      // a direct UPDATE by id is correct without a further subquery.
      if (itemIds.length === 0) return;
      await sql`
        UPDATE items
           SET last_checked_at = ${now}
         WHERE slug = ${slug}
           AND id = ANY(${sql.array(itemIds)}::uuid[])
      `;
    },

    // ─── Candidates ─────────────────────────────────────────────────────

    async insertCandidate(input: InsertCandidateInput) {
      const rows = await sql<CandidateRow[]>`
        INSERT INTO candidates (
          slug, run_id, label, body, source_url, discovered_by_model, normalized_key
        ) VALUES (
          ${input.slug},
          ${input.runId},
          ${input.label},
          ${input.body ?? null},
          ${input.sourceUrl ?? null},
          ${input.discoveredByModel},
          ${input.normalizedKey}
        )
        RETURNING *
      `;
      return rowToCandidate(rows[0]!);
    },

    async updateCandidateDedup(id, decision, matchedItemId, reasoning) {
      const rows = await sql<CandidateRow[]>`
        UPDATE candidates
           SET dedup_decision        = ${decision},
               dedup_matched_item_id = ${matchedItemId},
               dedup_reasoning       = ${reasoning}
         WHERE id = ${id}
        RETURNING *
      `;
      return rows[0] ? rowToCandidate(rows[0]) : null;
    },

    async updateCandidateJudgment(id, decision, yesCount, noCount, avgConfidence, promotedItemId) {
      const rows = await sql<CandidateRow[]>`
        UPDATE candidates
           SET judge_decision       = ${decision},
               judge_yes_count      = ${yesCount},
               judge_no_count       = ${noCount},
               judge_avg_confidence = ${avgConfidence},
               promoted_item_id     = ${promotedItemId}
         WHERE id = ${id}
        RETURNING *
      `;
      return rows[0] ? rowToCandidate(rows[0]) : null;
    },

    async listCandidatesByRun(runId) {
      const rows = await sql<CandidateRow[]>`
        SELECT * FROM candidates
         WHERE run_id = ${runId}
         ORDER BY created_at ASC
      `;
      return rows.map(rowToCandidate);
    },

    async getCandidate(id) {
      const rows = await sql<CandidateRow[]>`
        SELECT * FROM candidates WHERE id = ${id} LIMIT 1
      `;
      return rows[0] ? rowToCandidate(rows[0]) : null;
    },

    // ─── Votes ──────────────────────────────────────────────────────────

    async insertVote(input: InsertVoteInput) {
      const rows = await sql<VoteRow[]>`
        INSERT INTO votes (
          candidate_id, model, verdict, confidence, reasoning,
          input_tokens, output_tokens, cost_usd, latency_ms
        ) VALUES (
          ${input.candidateId},
          ${input.model},
          ${input.verdict},
          ${input.confidence},
          ${input.reasoning ?? null},
          ${input.inputTokens},
          ${input.outputTokens},
          ${input.costUsd},
          ${input.latencyMs ?? null}
        )
        RETURNING *
      `;
      return rowToVote(rows[0]!);
    },

    async listVotesByCandidate(candidateId) {
      const rows = await sql<VoteRow[]>`
        SELECT * FROM votes
         WHERE candidate_id = ${candidateId}
         ORDER BY created_at ASC
      `;
      return rows.map(rowToVote);
    },

    // ─── Prompt revisions ───────────────────────────────────────────────

    async insertPromptRevision(input: InsertPromptRevisionInput) {
      // Dedup-on-hash: hit returns the prior row, miss inserts and
      // returns the new one. The unique index on (slug, kind,
      // prompt_hash) is the race backstop.
      const hit = await sql<PromptRevisionRow[]>`
        SELECT * FROM prompt_revisions
         WHERE slug = ${input.slug}
           AND kind = ${input.kind}
           AND prompt_hash = ${input.promptHash}
         LIMIT 1
      `;
      if (hit[0]) return rowToPromptRevision(hit[0]);

      const inserted = await sql<PromptRevisionRow[]>`
        INSERT INTO prompt_revisions (slug, kind, prompt, prompt_hash)
        VALUES (${input.slug}, ${input.kind}, ${input.prompt}, ${input.promptHash})
        ON CONFLICT (slug, kind, prompt_hash) DO UPDATE SET prompt = EXCLUDED.prompt
        RETURNING *
      `;
      return rowToPromptRevision(inserted[0]!);
    },

    async listPromptRevisions(slug) {
      const rows = await sql<PromptRevisionRow[]>`
        SELECT * FROM prompt_revisions
         WHERE slug = ${slug}
         ORDER BY created_at DESC
      `;
      return rows.map(rowToPromptRevision);
    },

    async getPromptRevision(id) {
      const rows = await sql<PromptRevisionRow[]>`
        SELECT * FROM prompt_revisions WHERE id = ${id} LIMIT 1
      `;
      return rows[0] ? rowToPromptRevision(rows[0]) : null;
    },

    async getActivePrompts(slug) {
      const rows = await sql<
        Array<{
          definition_prompt: string | null;
          discovery_prompt: string | null;
          dedup_prompt: string | null;
          removal_prompt: string | null;
        }>
      >`
        SELECT
          pd.prompt AS definition_prompt,
          px.prompt AS discovery_prompt,
          pu.prompt AS dedup_prompt,
          pr.prompt AS removal_prompt
        FROM lists l
        LEFT JOIN prompt_revisions pd ON pd.id = l.active_definition_id
        LEFT JOIN prompt_revisions px ON px.id = l.active_discovery_id
        LEFT JOIN prompt_revisions pu ON pu.id = l.active_dedup_id
        LEFT JOIN prompt_revisions pr ON pr.id = l.active_removal_id
        WHERE l.slug = ${slug}
        LIMIT 1
      `;
      const row = rows[0];
      if (!row) {
        return { definition: null, discovery: null, dedup: null, removal: null };
      }
      return {
        definition: row.definition_prompt,
        discovery: row.discovery_prompt,
        dedup: row.dedup_prompt,
        removal: row.removal_prompt,
      };
    },

    // ─── Feedback ───────────────────────────────────────────────────────

    async insertFeedback(input: InsertFeedbackInput) {
      const rows = await sql<FeedbackRow[]>`
        INSERT INTO feedback_events (
          slug, item_id, verdict, reason, previously_confirmed
        ) VALUES (
          ${input.slug},
          ${input.itemId},
          ${input.verdict},
          ${input.reason ?? null},
          ${input.previouslyConfirmed ?? false}
        )
        RETURNING *
      `;
      return rowToFeedback(rows[0]!);
    },

    async listRecentFeedback(slug, verdict, limit) {
      // Pair each feedback event with the latest items row sharing the
      // event's canonical_id. The events table points at a specific
      // items.id, so look up that row's canonical_id and join to the
      // newest row per canonical.
      const rows = await sql<Array<FeedbackRow & { item: ItemRow }>>`
        SELECT
          fe.id, fe.slug, fe.item_id, fe.verdict, fe.reason,
          fe.previously_confirmed, fe.created_at,
          to_jsonb(latest.*) AS item
        FROM feedback_events fe
        JOIN items src ON src.id = fe.item_id
        JOIN LATERAL (
          SELECT * FROM items i2
           WHERE i2.canonical_id = src.canonical_id
           ORDER BY i2.created_at DESC, i2.id DESC
           LIMIT 1
        ) latest ON true
        WHERE fe.slug = ${slug}
          AND fe.verdict = ${verdict}
        ORDER BY fe.created_at DESC
        LIMIT ${limit}
      `;
      return rows.map(
        (r): FeedbackWithItem => ({
          event: rowToFeedback({
            id: r.id,
            slug: r.slug,
            item_id: r.item_id,
            verdict: r.verdict,
            reason: r.reason,
            previously_confirmed: r.previously_confirmed,
            created_at: r.created_at,
          }),
          item: rowToItem(r.item as ItemRow),
        }),
      );
    },

    async purgeFeedbackBefore(slug: string, before: Date) {
      const rows = await sql`
        DELETE FROM feedback_events
         WHERE slug = ${slug} AND created_at < ${before}
         RETURNING id
      `;
      return rows.length;
    },

    // ─── Runs ───────────────────────────────────────────────────────────

    async insertRun(input: InsertRunInput) {
      const rows = await sql<RunRow[]>`
        INSERT INTO runs (slug, trigger)
        VALUES (${input.slug}, ${input.trigger})
        RETURNING *
      `;
      return rowToRun(rows[0]!);
    },

    async completeRun(id, input: CompleteRunInput) {
      // Finalize run + bump parent list totals in a single transaction.
      const finalized = await sql.begin(async (tx) => {
        const runRows = await tx<RunRow[]>`
          UPDATE runs
             SET completed_at    = now(),
                 discovered      = ${input.discovered},
                 deduped         = ${input.deduped},
                 judged_accepted = ${input.judgedAccepted},
                 judged_pending  = ${input.judgedPending},
                 judged_rejected = ${input.judgedRejected},
                 removed         = ${input.removed},
                 cost_usd        = ${input.costUsd},
                 error           = ${input.error ?? null}
           WHERE id = ${id}
          RETURNING *
        `;
        const run = runRows[0];
        if (!run) return null;

        await tx`
          UPDATE lists
             SET total_cost_usd    = total_cost_usd + ${input.costUsd},
                 last_refreshed_at = COALESCE(${run.completed_at}, now()),
                 updated_at        = now()
           WHERE slug = ${run.slug}
        `;
        return run;
      });

      return finalized ? rowToRun(finalized) : null;
    },

    async listRuns(slug, input: ListRunsInput) {
      const rows = await sql<RunRow[]>`
        SELECT * FROM runs
         WHERE slug = ${slug}
         ORDER BY started_at DESC
         LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      return rows.map(rowToRun);
    },

    async getRun(id) {
      const rows = await sql<RunRow[]>`
        SELECT * FROM runs WHERE id = ${id} LIMIT 1
      `;
      return rows[0] ? rowToRun(rows[0]) : null;
    },

    // ─── Scheduler ──────────────────────────────────────────────────────

    async findDueLists(now, limit) {
      const rows = await sql<ListRow[]>`
        SELECT * FROM lists
         WHERE next_refresh_at IS NOT NULL
           AND next_refresh_at <= ${now}
         ORDER BY next_refresh_at ASC
         LIMIT ${limit}
      `;
      return rows.map(rowToList);
    },

    async bumpNextRefresh(slug, now) {
      await sql`
        UPDATE lists
           SET next_refresh_at = CASE
             WHEN refresh_interval_hours IS NULL THEN next_refresh_at
             ELSE ${now}::timestamptz + (refresh_interval_hours::text || ' hours')::interval
           END,
               updated_at = now()
         WHERE slug = ${slug}
      `;
    },

    // ─── Rejected candidates (do-not-propose block) ─────────────────────

    async listRecentRejectedCandidates(slug, limit) {
      // Newest judge-rejected candidate per label, with the best 'no'-vote
      // reasoning. DISTINCT ON (normalized_key) collapses each label to its
      // newest rejection. The outer ORDER BY created_at DESC then keeps the
      // most-recently-rejected labels under LIMIT — candidates.id is a random
      // uuid, so ordering by id would return an arbitrary subset, not the
      // recent negatives §4.3 wants surfaced. The LATERAL join picks the
      // highest-confidence 'no' vote; COALESCE falls back to '' if none.
      const rows = await sql<Array<{ label: string; reason: string }>>`
        SELECT c.label,
               COALESCE(best_vote.reasoning, '') AS reason
          FROM (
            SELECT DISTINCT ON (normalized_key)
                   id, label, normalized_key, created_at
              FROM candidates
             WHERE slug = ${slug}
               AND judge_decision = 'reject'
             ORDER BY normalized_key, created_at DESC, id DESC
          ) c
          LEFT JOIN LATERAL (
            SELECT reasoning
              FROM votes
             WHERE candidate_id = c.id
               AND verdict = 'no'
               AND reasoning IS NOT NULL
             ORDER BY confidence DESC
             LIMIT 1
          ) best_vote ON true
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ${limit}
      `;
      return rows.map((r) => ({ label: r.label, reason: r.reason }));
    },

    // ─── Stats ──────────────────────────────────────────────────────────

    async getStats(): Promise<ListStats> {
      const [lists] = await sql<Array<{ count: string }>>`
        SELECT COUNT(*)::text AS count FROM lists
      `;
      const [items] = await sql<Array<{ count: string }>>`
        SELECT COUNT(*)::text AS count FROM items
      `;
      const [cands] = await sql<Array<{ count: string }>>`
        SELECT COUNT(*)::text AS count FROM candidates
      `;
      const [votes] = await sql<Array<{ count: string }>>`
        SELECT COUNT(*)::text AS count FROM votes
      `;
      const [cost] = await sql<Array<{ sum: string | null }>>`
        SELECT COALESCE(SUM(total_cost_usd), 0)::text AS sum FROM lists
      `;
      return {
        list_count: Number(lists!.count),
        item_count: Number(items!.count),
        candidate_count: Number(cands!.count),
        vote_count: Number(votes!.count),
        total_cost_usd: Number(cost!.sum ?? 0),
      };
    },
  };
}
