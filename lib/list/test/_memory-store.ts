import { randomUUID } from "node:crypto";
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
  VoteRecord,
} from "../src/types.js";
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
} from "../src/lib/store.js";

const PROMPT_KINDS: readonly PromptKind[] = ["definition", "discovery", "dedup", "removal"];

function counterColumnFor(
  status: ItemStatus,
): "confirmedCount" | "pendingCount" | "rejectedCount" | null {
  if (status === "confirmed") return "confirmedCount";
  if (status === "pending") return "pendingCount";
  if (status === "rejected") return "rejectedCount";
  return null;
}

/**
 * In-memory ListStore for tests. Mirrors the postgres impl's semantics:
 *
 *   • items are append-only — status changes insert a new row with the
 *     same canonical_id rather than mutating in place. Reads that ask
 *     "what's the current state of this canonical?" reduce to "newest
 *     row per canonical_id".
 *
 *   • insertItem / updateItemStatus bump (and on transitions, shift)
 *     the parent list's denormalized confirmed/pending/rejected counters.
 *
 *   • prompt_revisions are hash-deduped on (slug, kind, prompt_hash);
 *     createList seeds one of each kind and points the four active_*_id
 *     columns at them.
 *
 *   • completeRun finalises the run row and bumps the parent list's
 *     total_cost_usd + last_refreshed_at.
 */
export { createMemoryListStore as createMemoryStore };

export function createMemoryListStore(now: () => Date = () => new Date()): ListStore {
  const lists = new Map<string, ListRecord>();
  const items = new Map<string, ItemRecord>(); // id → row (append-only)
  const candidates = new Map<string, CandidateRecord>();
  const votes = new Map<string, VoteRecord>();
  const promptRevisions = new Map<string, PromptRevisionRecord>();
  const feedbackEvents = new Map<string, FeedbackEventRecord>();
  const runs = new Map<string, RunRecord>();

  function touch(slug: string) {
    const l = lists.get(slug);
    if (l) l.updatedAt = now();
  }

  function latestItemByCanonical(canonicalId: string): ItemRecord | null {
    let best: ItemRecord | null = null;
    for (const it of items.values()) {
      if (it.canonicalId !== canonicalId) continue;
      if (!best) {
        best = it;
        continue;
      }
      const bt = best.createdAt.getTime();
      const it_t = it.createdAt.getTime();
      if (it_t > bt || (it_t === bt && it.id > best.id)) best = it;
    }
    return best;
  }

  function newestPerCanonicalForSlug(slug: string): ItemRecord[] {
    const groups = new Map<string, ItemRecord>();
    for (const it of items.values()) {
      if (it.slug !== slug) continue;
      const prior = groups.get(it.canonicalId);
      if (!prior) {
        groups.set(it.canonicalId, it);
        continue;
      }
      const pt = prior.createdAt.getTime();
      const it_t = it.createdAt.getTime();
      if (it_t > pt || (it_t === pt && it.id > prior.id)) {
        groups.set(it.canonicalId, it);
      }
    }
    return Array.from(groups.values());
  }

  async function sha256Hex(input: string): Promise<string> {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function findPromptRevision(
    slug: string,
    kind: PromptKind,
    promptHash: string,
  ): PromptRevisionRecord | null {
    for (const pr of promptRevisions.values()) {
      if (pr.slug === slug && pr.kind === kind && pr.promptHash === promptHash) return pr;
    }
    return null;
  }

  function upsertPromptRevision(
    slug: string,
    kind: PromptKind,
    prompt: string,
    promptHash: string,
  ): PromptRevisionRecord {
    const existing = findPromptRevision(slug, kind, promptHash);
    if (existing) return existing;
    const rev: PromptRevisionRecord = {
      id: randomUUID(),
      slug,
      kind,
      prompt,
      promptHash,
      createdAt: now(),
    };
    promptRevisions.set(rev.id, rev);
    return rev;
  }

  return {
    // ─── Lists ────────────────────────────────────────────────────────

    async getList(slug) {
      const l = lists.get(slug);
      return l ? { ...l } : null;
    },

    async createList(input: CreateListInput) {
      const t = now();
      const hashes = {
        definition: await sha256Hex(input.definition),
        discovery: await sha256Hex(input.discovery),
        dedup: await sha256Hex(input.dedup),
        removal: await sha256Hex(input.removal),
      };
      const defRev = upsertPromptRevision(input.slug, "definition", input.definition, hashes.definition);
      const discRev = upsertPromptRevision(input.slug, "discovery", input.discovery, hashes.discovery);
      const dedupRev = upsertPromptRevision(input.slug, "dedup", input.dedup, hashes.dedup);
      const remRev = upsertPromptRevision(input.slug, "removal", input.removal, hashes.removal);

      const record: ListRecord = {
        slug: input.slug,
        title: input.title,
        activeDefinitionId: defRev.id,
        activeDiscoveryId: discRev.id,
        activeDedupId: dedupRev.id,
        activeRemovalId: remRev.id,
        confirmedCount: 0,
        pendingCount: 0,
        rejectedCount: 0,
        totalCostUsd: 0,
        lastRefreshedAt: null,
        nextRefreshAt: null,
        refreshIntervalHours: null,
        removalIntervalHours: null,
        createdAt: t,
        updatedAt: t,
      };
      lists.set(record.slug, record);
      return { ...record };
    },

    async updateListPrompts(slug, prompts) {
      const l = lists.get(slug);
      if (!l) return null;

      for (const kind of PROMPT_KINDS) {
        const prompt = prompts[kind];
        if (prompt === undefined) continue;
        const hash = await sha256Hex(prompt);
        const rev = upsertPromptRevision(slug, kind, prompt, hash);
        if (kind === "definition") l.activeDefinitionId = rev.id;
        else if (kind === "discovery") l.activeDiscoveryId = rev.id;
        else if (kind === "dedup") l.activeDedupId = rev.id;
        else l.activeRemovalId = rev.id;
      }
      l.updatedAt = now();
      return { ...l };
    },

    async updateListSchedule(slug, input: UpdateListScheduleInput) {
      const l = lists.get(slug);
      if (!l) return null;
      if ("refreshIntervalHours" in input) l.refreshIntervalHours = input.refreshIntervalHours ?? null;
      if ("removalIntervalHours" in input) l.removalIntervalHours = input.removalIntervalHours ?? null;
      if ("nextRefreshAt" in input) l.nextRefreshAt = input.nextRefreshAt ?? null;
      l.updatedAt = now();
      return { ...l };
    },

    async deleteList(slug) {
      const existed = lists.delete(slug);
      if (!existed) return false;
      // Cascade: remove items, candidates+votes, prompt revisions, feedback, runs for this slug.
      for (const [id, it] of items) if (it.slug === slug) items.delete(id);
      for (const [id, c] of candidates) {
        if (c.slug === slug) {
          candidates.delete(id);
          for (const [vid, v] of votes) if (v.candidateId === id) votes.delete(vid);
        }
      }
      for (const [id, pr] of promptRevisions) if (pr.slug === slug) promptRevisions.delete(id);
      for (const [id, fe] of feedbackEvents) if (fe.slug === slug) feedbackEvents.delete(id);
      for (const [id, r] of runs) if (r.slug === slug) runs.delete(id);
      return true;
    },

    async listLists(input: ListListsInput) {
      const out = Array.from(lists.values()).sort((a, b) =>
        a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0,
      );
      return out.slice(input.offset, input.offset + input.limit).map((l) => ({ ...l }));
    },

    // ─── Items ────────────────────────────────────────────────────────

    async listItems(input: ListItemsInput) {
      const status = input.status ?? "confirmed";
      const since = input.since ?? null;
      // Newest-row-per-canonical_id for this slug, then filter.
      let rows = newestPerCanonicalForSlug(input.slug);
      if (status !== "all") rows = rows.filter((r) => r.status === status);
      if (since !== null) rows = rows.filter((r) => r.createdAt.getTime() > since.getTime());
      rows.sort((a, b) => {
        const d = b.createdAt.getTime() - a.createdAt.getTime();
        if (d !== 0) return d;
        return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
      });
      return rows.slice(input.offset, input.offset + input.limit).map((r) => ({ ...r }));
    },

    async insertItem(input: InsertItemInput) {
      const l = lists.get(input.slug);
      const canonicalId = input.canonicalId ?? randomUUID();
      const row: ItemRecord = {
        id: randomUUID(),
        slug: input.slug,
        canonicalId,
        label: input.label,
        body: input.body ?? null,
        sourceUrl: input.sourceUrl ?? null,
        status: input.status,
        discoveredByModel: input.discoveredByModel ?? null,
        discoveryRunId: input.discoveryRunId ?? null,
        duplicateOf: input.duplicateOf ?? null,
        lastCheckedAt: null,
        createdAt: now(),
      };
      items.set(row.id, row);

      if (l) {
        const col = counterColumnFor(input.status);
        if (col) (l[col] as number) = (l[col] as number) + 1;
        l.updatedAt = now();
      }
      return { ...row };
    },

    async getItem(slug, id) {
      const it = items.get(id);
      if (!it || it.slug !== slug) return null;
      return { ...it };
    },

    async updateItemStatus(slug, id, status, opts?: UpdateItemStatusOpts) {
      const target = items.get(id);
      if (!target || target.slug !== slug) return null;
      const latest = latestItemByCanonical(target.canonicalId) ?? target;
      const prevStatus = latest.status;

      const inserted: ItemRecord = {
        id: randomUUID(),
        slug: latest.slug,
        canonicalId: latest.canonicalId,
        label: latest.label,
        body: latest.body,
        sourceUrl: latest.sourceUrl,
        status,
        discoveredByModel: latest.discoveredByModel,
        discoveryRunId: latest.discoveryRunId,
        duplicateOf: opts?.duplicateOf ?? latest.duplicateOf,
        lastCheckedAt: null,
        createdAt: now(),
      };
      items.set(inserted.id, inserted);

      const l = lists.get(slug);
      if (l) {
        const prev = counterColumnFor(prevStatus);
        const next = counterColumnFor(status);
        if (prev !== next) {
          if (prev) (l[prev] as number) = Math.max((l[prev] as number) - 1, 0);
          if (next) (l[next] as number) = (l[next] as number) + 1;
        }
        l.updatedAt = now();
      }
      return { ...inserted };
    },

    async listConfirmedForDedup(slug, limit) {
      const rows = newestPerCanonicalForSlug(slug).filter((r) => r.status === "confirmed");
      rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return rows.slice(0, limit).map(
        (r): DedupPrefilterRow => ({ id: r.id, label: r.label, sourceUrl: r.sourceUrl }),
      );
    },

    async listConfirmedForRemovalSweep(slug, limit) {
      const rows = newestPerCanonicalForSlug(slug).filter((r) => r.status === "confirmed");
      // §4.4: order by last_checked_at ASC NULLS FIRST — never-checked items first.
      rows.sort((a, b) => {
        const aTs = a.lastCheckedAt?.getTime() ?? null;
        const bTs = b.lastCheckedAt?.getTime() ?? null;
        if (aTs === null && bTs === null) return 0;
        if (aTs === null) return -1; // a (NULL) before b
        if (bTs === null) return 1;  // b (NULL) before a
        return aTs - bTs;
      });
      return rows.slice(0, limit).map((r) => ({ ...r }));
    },

    async stampRemovalSweepChecked(slug, itemIds, t) {
      const idSet = new Set(itemIds);
      for (const item of items.values()) {
        if (item.slug === slug && idSet.has(item.id)) {
          item.lastCheckedAt = t;
        }
      }
    },

    async listRecentRejectedCandidates(slug, limit) {
      // Collect all judge-rejected candidates for this slug.
      const rejected: CandidateRecord[] = [];
      for (const c of candidates.values()) {
        if (c.slug === slug && c.judgeDecision === "reject") rejected.push(c);
      }
      // Newest-first, then de-duplicate by normalizedKey (keep newest).
      rejected.sort((a, b) => {
        const d = b.createdAt.getTime() - a.createdAt.getTime();
        if (d !== 0) return d;
        return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
      });
      const seen = new Set<string>();
      const deduped: CandidateRecord[] = [];
      for (const c of rejected) {
        if (seen.has(c.normalizedKey)) continue;
        seen.add(c.normalizedKey);
        deduped.push(c);
      }
      // For each, find the best 'no' vote reasoning.
      return deduped.slice(0, limit).map((c) => {
        const candidateVotes: VoteRecord[] = [];
        for (const v of votes.values()) {
          if (v.candidateId === c.id) candidateVotes.push(v);
        }
        // Highest-confidence 'no' vote with non-null reasoning.
        const noVotes = candidateVotes
          .filter((v) => v.verdict === "no" && v.reasoning !== null)
          .sort((a, b) => b.confidence - a.confidence);
        const reason = noVotes[0]?.reasoning ?? "";
        return { label: c.label, reason };
      });
    },

    // ─── Candidates ───────────────────────────────────────────────────

    async insertCandidate(input: InsertCandidateInput) {
      const row: CandidateRecord = {
        id: randomUUID(),
        slug: input.slug,
        runId: input.runId,
        label: input.label,
        body: input.body ?? null,
        sourceUrl: input.sourceUrl ?? null,
        discoveredByModel: input.discoveredByModel,
        normalizedKey: input.normalizedKey,
        dedupDecision: null,
        dedupMatchedItemId: null,
        dedupReasoning: null,
        judgeDecision: null,
        judgeYesCount: 0,
        judgeNoCount: 0,
        judgeAvgConfidence: null,
        promotedItemId: null,
        createdAt: now(),
      };
      candidates.set(row.id, row);
      return { ...row };
    },

    async updateCandidateDedup(
      id,
      decision: DedupDecision,
      matchedItemId,
      reasoning,
    ) {
      const c = candidates.get(id);
      if (!c) return null;
      c.dedupDecision = decision;
      c.dedupMatchedItemId = matchedItemId;
      c.dedupReasoning = reasoning;
      return { ...c };
    },

    async updateCandidateJudgment(
      id,
      decision: JudgeDecision,
      yesCount,
      noCount,
      avgConfidence,
      promotedItemId,
    ) {
      const c = candidates.get(id);
      if (!c) return null;
      c.judgeDecision = decision;
      c.judgeYesCount = yesCount;
      c.judgeNoCount = noCount;
      c.judgeAvgConfidence = avgConfidence;
      c.promotedItemId = promotedItemId;
      return { ...c };
    },

    async listCandidatesByRun(runId) {
      const out: CandidateRecord[] = [];
      for (const c of candidates.values()) if (c.runId === runId) out.push({ ...c });
      out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return out;
    },

    async getCandidate(id) {
      const c = candidates.get(id);
      return c ? { ...c } : null;
    },

    // ─── Votes ────────────────────────────────────────────────────────

    async insertVote(input: InsertVoteInput) {
      const row: VoteRecord = {
        id: randomUUID(),
        candidateId: input.candidateId,
        model: input.model,
        verdict: input.verdict,
        confidence: input.confidence,
        reasoning: input.reasoning ?? null,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        costUsd: input.costUsd,
        latencyMs: input.latencyMs ?? null,
        createdAt: now(),
      };
      votes.set(row.id, row);
      return { ...row };
    },

    async listVotesByCandidate(candidateId) {
      const out: VoteRecord[] = [];
      for (const v of votes.values()) if (v.candidateId === candidateId) out.push({ ...v });
      out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return out;
    },

    // ─── Prompt revisions ─────────────────────────────────────────────

    async insertPromptRevision(input: InsertPromptRevisionInput) {
      const existing = findPromptRevision(input.slug, input.kind, input.promptHash);
      if (existing) return { ...existing };
      const rev: PromptRevisionRecord = {
        id: randomUUID(),
        slug: input.slug,
        kind: input.kind,
        prompt: input.prompt,
        promptHash: input.promptHash,
        createdAt: now(),
      };
      promptRevisions.set(rev.id, rev);
      return { ...rev };
    },

    async listPromptRevisions(slug) {
      const out: PromptRevisionRecord[] = [];
      for (const pr of promptRevisions.values()) if (pr.slug === slug) out.push({ ...pr });
      out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return out;
    },

    async getPromptRevision(id) {
      const pr = promptRevisions.get(id);
      return pr ? { ...pr } : null;
    },

    async getActivePrompts(slug) {
      const l = lists.get(slug);
      if (!l) {
        return { definition: null, discovery: null, dedup: null, removal: null };
      }
      const lookup = (id: string | null): string | null => {
        if (!id) return null;
        const pr = promptRevisions.get(id);
        return pr ? pr.prompt : null;
      };
      return {
        definition: lookup(l.activeDefinitionId),
        discovery: lookup(l.activeDiscoveryId),
        dedup: lookup(l.activeDedupId),
        removal: lookup(l.activeRemovalId),
      };
    },

    // ─── Feedback ─────────────────────────────────────────────────────

    async insertFeedback(input: InsertFeedbackInput) {
      const row: FeedbackEventRecord = {
        id: randomUUID(),
        slug: input.slug,
        itemId: input.itemId,
        verdict: input.verdict,
        reason: input.reason ?? null,
        previouslyConfirmed: input.previouslyConfirmed ?? false,
        createdAt: now(),
      };
      feedbackEvents.set(row.id, row);
      touch(input.slug);
      return { ...row };
    },

    async listRecentFeedback(slug, verdict: FeedbackVerdict, limit) {
      const events: FeedbackEventRecord[] = [];
      for (const fe of feedbackEvents.values()) {
        if (fe.slug === slug && fe.verdict === verdict) events.push(fe);
      }
      events.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      const out: FeedbackWithItem[] = [];
      for (const event of events.slice(0, limit)) {
        const src = items.get(event.itemId);
        if (!src) continue;
        const latest = latestItemByCanonical(src.canonicalId);
        if (!latest) continue;
        out.push({ event: { ...event }, item: { ...latest } });
      }
      return out;
    },

    async purgeFeedbackBefore(slug: string, before: Date) {
      let count = 0;
      for (const [id, fe] of feedbackEvents) {
        if (fe.slug === slug && fe.createdAt < before) {
          feedbackEvents.delete(id);
          count++;
        }
      }
      return count;
    },

    // ─── Runs ─────────────────────────────────────────────────────────

    async insertRun(input: InsertRunInput) {
      const row: RunRecord = {
        id: randomUUID(),
        slug: input.slug,
        trigger: input.trigger,
        startedAt: now(),
        completedAt: null,
        discovered: 0,
        deduped: 0,
        judgedAccepted: 0,
        judgedPending: 0,
        judgedRejected: 0,
        removed: 0,
        costUsd: 0,
        error: null,
      };
      runs.set(row.id, row);
      return { ...row };
    },

    async completeRun(id, input: CompleteRunInput) {
      const r = runs.get(id);
      if (!r) return null;
      r.completedAt = now();
      r.discovered = input.discovered;
      r.deduped = input.deduped;
      r.judgedAccepted = input.judgedAccepted;
      r.judgedPending = input.judgedPending;
      r.judgedRejected = input.judgedRejected;
      r.removed = input.removed;
      r.costUsd = input.costUsd;
      r.error = input.error ?? null;

      const l = lists.get(r.slug);
      if (l) {
        l.totalCostUsd += input.costUsd;
        l.lastRefreshedAt = r.completedAt;
        l.updatedAt = now();
      }
      return { ...r };
    },

    async listRuns(slug, input: ListRunsInput) {
      const out: RunRecord[] = [];
      for (const r of runs.values()) if (r.slug === slug) out.push({ ...r });
      out.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
      return out.slice(input.offset, input.offset + input.limit);
    },

    async getRun(id) {
      const r = runs.get(id);
      return r ? { ...r } : null;
    },

    // ─── Scheduler ────────────────────────────────────────────────────

    async findDueLists(t: Date, limit: number) {
      const due: ListRecord[] = [];
      for (const l of lists.values()) {
        if (l.nextRefreshAt && l.nextRefreshAt.getTime() <= t.getTime()) due.push(l);
      }
      due.sort((a, b) => (a.nextRefreshAt!.getTime() - b.nextRefreshAt!.getTime()));
      return due.slice(0, limit).map((l) => ({ ...l }));
    },

    async bumpNextRefresh(slug, t: Date) {
      const l = lists.get(slug);
      if (!l || l.refreshIntervalHours === null) return;
      l.nextRefreshAt = new Date(t.getTime() + l.refreshIntervalHours * 3_600_000);
      l.updatedAt = now();
    },

    // ─── Stats ────────────────────────────────────────────────────────

    async getStats(): Promise<ListStats> {
      let totalCost = 0;
      for (const l of lists.values()) totalCost += l.totalCostUsd;
      return {
        list_count: lists.size,
        item_count: items.size,
        candidate_count: candidates.size,
        vote_count: votes.size,
        total_cost_usd: totalCost,
      };
    },
  };
}
