import { createHash } from "node:crypto";
import { Hono } from "hono";
import { requireMaster } from "../middleware/require-master.js";
import type { ListStore } from "../lib/store.js";
import type { Runner } from "../lib/run.js";
import type {
  CandidateRecord,
  FeedbackVerdict,
  ItemRecord,
  ItemStatus,
  ListRecord,
  PromptKind,
  PromptRevisionRecord,
  RunRecord,
  VoteRecord,
} from "../types.js";

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const DEFAULT_ITEM_LIMIT = 100;
const MAX_ITEM_LIMIT = 500;
const DEFAULT_RUN_LIMIT = 20;
const MAX_RUN_LIMIT = 100;
const DEFAULT_MAX_CANDIDATES = 20;
const MAX_MAX_CANDIDATES = 100;

const PROMPT_KINDS: readonly PromptKind[] = [
  "definition",
  "discovery",
  "dedup",
  "removal",
];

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

function listToJson(l: ListRecord) {
  return {
    slug: l.slug,
    title: l.title,
    active_definition_id: l.activeDefinitionId,
    active_discovery_id: l.activeDiscoveryId,
    active_dedup_id: l.activeDedupId,
    active_removal_id: l.activeRemovalId,
    confirmed_count: l.confirmedCount,
    pending_count: l.pendingCount,
    rejected_count: l.rejectedCount,
    total_cost_usd: l.totalCostUsd,
    last_refreshed_at: l.lastRefreshedAt?.toISOString() ?? null,
    next_refresh_at: l.nextRefreshAt?.toISOString() ?? null,
    refresh_interval_hours: l.refreshIntervalHours,
    removal_interval_hours: l.removalIntervalHours,
    created_at: l.createdAt.toISOString(),
    updated_at: l.updatedAt.toISOString(),
  };
}

function runToJson(r: RunRecord) {
  return {
    id: r.id,
    slug: r.slug,
    trigger: r.trigger,
    started_at: r.startedAt.toISOString(),
    completed_at: r.completedAt?.toISOString() ?? null,
    discovered: r.discovered,
    deduped: r.deduped,
    judged_accepted: r.judgedAccepted,
    judged_pending: r.judgedPending,
    judged_rejected: r.judgedRejected,
    removed: r.removed,
    cost_usd: r.costUsd,
    error: r.error,
  };
}

function voteToJson(v: VoteRecord) {
  return {
    id: v.id,
    candidate_id: v.candidateId,
    model: v.model,
    verdict: v.verdict,
    confidence: v.confidence,
    reasoning: v.reasoning,
    input_tokens: v.inputTokens,
    output_tokens: v.outputTokens,
    cost_usd: v.costUsd,
    latency_ms: v.latencyMs,
    created_at: v.createdAt.toISOString(),
  };
}

function promptRevisionToJson(p: PromptRevisionRecord) {
  return {
    id: p.id,
    slug: p.slug,
    kind: p.kind,
    prompt: p.prompt,
    prompt_hash: p.promptHash,
    created_at: p.createdAt.toISOString(),
  };
}

function itemToJson(i: ItemRecord) {
  return {
    id: i.id,
    slug: i.slug,
    canonical_id: i.canonicalId,
    label: i.label,
    body: i.body,
    source_url: i.sourceUrl,
    status: i.status,
    discovered_by_model: i.discoveredByModel,
    discovery_run_id: i.discoveryRunId,
    duplicate_of: i.duplicateOf,
    created_at: i.createdAt.toISOString(),
  };
}

/**
 * Build the §2.1 envelope for one item: the item shape plus a
 * `provenance` block sourced from the candidate row that promoted it
 * (if any). The judge vote tally comes from the candidate columns;
 * the `models` list comes from the votes rows.
 */
async function buildItemWithProvenance(
  store: ListStore,
  item: ItemRecord,
): Promise<unknown> {
  // Find the most recent candidate row whose promoted_item_id keys to
  // any items row sharing this canonical_id. We don't have a direct
  // "find candidate by canonical_id" path on the store, so we walk via
  // the item's own id first — if no candidate promoted *this* row,
  // provenance falls back to the bare item shape.
  let candidate: CandidateRecord | null = null;
  let votes: VoteRecord[] = [];

  // The store doesn't expose a "candidate by promoted item id" lookup
  // directly; the cheapest available path is: if the item carries a
  // discovery_run_id, scan that run's candidates and pick the one
  // promoting an item with our canonical_id. That keeps a single
  // round-trip per item in the common case (one run per candidate).
  if (item.discoveryRunId) {
    try {
      const runCandidates = await store.listCandidatesByRun(item.discoveryRunId);
      candidate =
        runCandidates.find((c) => c.promotedItemId === item.id) ??
        runCandidates.find((c) => c.label === item.label) ??
        null;
      if (candidate) {
        votes = await store.listVotesByCandidate(candidate.id);
      }
    } catch {
      // Provenance lookup is best-effort; if it fails we still serve
      // the bare item shape.
    }
  }

  const yesCount = votes.filter((v) => v.verdict === "yes").length;
  const noCount = votes.filter((v) => v.verdict === "no").length;
  const models = votes.map((v) => v.model);

  // confirmed_at is the timestamp of the *current* row when status is
  // confirmed; for pending/rejected the same created_at is the
  // transition time. Either way `created_at` is the right ISO field
  // per SPEC §2.1's example.
  return {
    id: item.id,
    canonical_id: item.canonicalId,
    label: item.label,
    body: item.body,
    source_url: item.sourceUrl,
    status: item.status,
    provenance: {
      discovered_by: item.discoveredByModel,
      source_url: item.sourceUrl,
      discovery_run_id: item.discoveryRunId,
      judge_votes: {
        yes: yesCount,
        no: noCount,
        models,
      },
    },
    confirmed_at: item.status === "confirmed" ? item.createdAt.toISOString() : null,
    created_at: item.createdAt.toISOString(),
  };
}

export interface ListRouteDeps {
  store: ListStore;
  /**
   * Refresh runner. Optional: when complete/polls are not configured the
   * service still serves the read routes from the store, but
   * `POST /api/list/:slug/refresh` returns 503.
   */
  runner?: Runner;
}

export function createListRoutes(deps: ListRouteDeps): Hono {
  const { store, runner } = deps;
  const app = new Hono();

  // ---------- READ routes (any valid bearer token; §8) ----------

  // GET /api/list — list all lists.
  app.get("/api/list", async (c) => {
    const limit = parsePositiveInt(c.req.query("limit"), 50, 200);
    const offset = parseNonNegativeInt(c.req.query("offset"), 0);
    const lists = await store.listLists({ limit, offset });
    return c.json({
      lists: lists.map(listToJson),
      limit,
      offset,
    });
  });

  // GET /api/list/:slug — read list members in the §2.1 envelope.
  app.get("/api/list/:slug", async (c) => {
    const slug = c.req.param("slug");
    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const statusParam = c.req.query("status") ?? "confirmed";
    const allowedStatuses: ReadonlyArray<ItemStatus | "all"> = [
      "confirmed",
      "pending",
      "rejected",
      "removed",
      "duplicate",
      "all",
    ];
    if (!allowedStatuses.includes(statusParam as ItemStatus | "all")) {
      return c.json({ error: "Invalid status" }, 400);
    }
    const limit = parsePositiveInt(c.req.query("limit"), DEFAULT_ITEM_LIMIT, MAX_ITEM_LIMIT);
    const offset = parseNonNegativeInt(c.req.query("offset"), 0);

    let since: Date | undefined;
    const sinceParam = c.req.query("since");
    if (sinceParam) {
      const d = new Date(sinceParam);
      if (Number.isNaN(d.getTime())) {
        return c.json({ error: "Invalid since timestamp" }, 400);
      }
      since = d;
    }

    const items = await store.listItems({
      slug,
      status: statusParam as ItemStatus | "all",
      limit,
      offset,
      since,
    });

    const itemPayloads = await Promise.all(
      items.map((it) => buildItemWithProvenance(store, it)),
    );

    return c.json({
      slug: list.slug,
      title: list.title,
      item_count: list.confirmedCount,
      pending_count: list.pendingCount,
      last_refreshed_at: list.lastRefreshedAt?.toISOString() ?? null,
      items: itemPayloads,
      limit,
      offset,
    });
  });

  // GET /api/list/:slug/runs — refresh-run history.
  app.get("/api/list/:slug/runs", async (c) => {
    const slug = c.req.param("slug");
    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const limit = parsePositiveInt(c.req.query("limit"), DEFAULT_RUN_LIMIT, MAX_RUN_LIMIT);
    const offset = parseNonNegativeInt(c.req.query("offset"), 0);
    const runs = await store.listRuns(slug, { limit, offset });
    return c.json({
      slug,
      runs: runs.map(runToJson),
      limit,
      offset,
    });
  });

  // GET /api/list/:slug/runs/:run_id — single run with per-candidate
  // vote breakdown.
  app.get("/api/list/:slug/runs/:run_id", async (c) => {
    const slug = c.req.param("slug");
    const runId = c.req.param("run_id");

    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const run = await store.getRun(runId);
    if (!run || run.slug !== slug) {
      return c.json({ error: "run not found" }, 404);
    }

    const candidates = await store.listCandidatesByRun(runId);
    const candidatePayloads = await Promise.all(
      candidates.map(async (cand) => {
        const votes = await store.listVotesByCandidate(cand.id);
        return {
          id: cand.id,
          label: cand.label,
          body: cand.body,
          source_url: cand.sourceUrl,
          discovered_by_model: cand.discoveredByModel,
          normalized_key: cand.normalizedKey,
          dedup_decision: cand.dedupDecision,
          dedup_matched_item_id: cand.dedupMatchedItemId,
          dedup_reasoning: cand.dedupReasoning,
          judge_decision: cand.judgeDecision,
          judge_yes_count: cand.judgeYesCount,
          judge_no_count: cand.judgeNoCount,
          judge_avg_confidence: cand.judgeAvgConfidence,
          promoted_item_id: cand.promotedItemId,
          created_at: cand.createdAt.toISOString(),
          votes: votes.map(voteToJson),
        };
      }),
    );

    return c.json({
      slug,
      run: runToJson(run),
      candidates: candidatePayloads,
    });
  });

  // GET /api/list/:slug/prompts — prompt revision history grouped by kind,
  // newest first per group.
  app.get("/api/list/:slug/prompts", async (c) => {
    const slug = c.req.param("slug");
    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const revisions = await store.listPromptRevisions(slug);
    const grouped: Record<PromptKind, ReturnType<typeof promptRevisionToJson>[]> = {
      definition: [],
      discovery: [],
      dedup: [],
      removal: [],
    };
    for (const rev of revisions) {
      grouped[rev.kind].push(promptRevisionToJson(rev));
    }
    for (const kind of PROMPT_KINDS) {
      grouped[kind].sort((a, b) => b.created_at.localeCompare(a.created_at));
    }
    return c.json({
      slug,
      prompts: grouped,
      active: {
        definition: list.activeDefinitionId,
        discovery: list.activeDiscoveryId,
        dedup: list.activeDedupId,
        removal: list.activeRemovalId,
      },
    });
  });

  // ---------- WRITE routes (master key only in v1; §8) ----------

  app.use("/api/list", requireMaster);
  app.use("/api/list/:slug", requireMaster);
  app.use("/api/list/:slug/prompts", requireMaster);
  app.use("/api/list/:slug/refresh", requireMaster);
  app.use("/api/list/:slug/items/*", requireMaster);

  // POST /api/list — create a new list with its four policy prompts.
  app.post("/api/list", async (c) => {
    let body: {
      slug?: string;
      title?: string;
      definition?: string;
      discovery?: string;
      dedup?: string;
      removal?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    if (typeof body.slug !== "string" || !SLUG_RE.test(body.slug)) {
      return c.json(
        { error: "slug must be lowercase, URL-safe (letters, digits, hyphens; not leading/trailing hyphen)" },
        400,
      );
    }
    if (typeof body.title !== "string" || body.title.trim().length === 0) {
      return c.json({ error: "title is required" }, 400);
    }
    for (const kind of PROMPT_KINDS) {
      const v = body[kind];
      if (typeof v !== "string" || v.trim().length === 0) {
        return c.json({ error: `${kind} prompt is required` }, 400);
      }
    }

    const existing = await store.getList(body.slug);
    if (existing) {
      return c.json({ error: "slug already exists" }, 409);
    }

    // The store's createList contract (see lib/store.ts) seeds the four
    // prompt_revisions rows in the same txn and points the four
    // active_*_id columns at them. The promptHashes are recomputed
    // inside the store implementation against the raw text we hand it.
    // We still compute one here to validate hashability and to keep
    // the route's contract obvious to readers.
    const _hashes = {
      definition: sha256(body.definition!),
      discovery: sha256(body.discovery!),
      dedup: sha256(body.dedup!),
      removal: sha256(body.removal!),
    };
    void _hashes;

    const created = await store.createList({
      slug: body.slug,
      title: body.title.trim(),
      definition: body.definition!,
      discovery: body.discovery!,
      dedup: body.dedup!,
      removal: body.removal!,
    });
    return c.json({ list: listToJson(created) }, 201);
  });

  // PATCH /api/list/:slug/prompts — update one or more of the four
  // policy prompts. Each change appends a new prompt_revisions row
  // (hash-deduped) and repoints `active_*_id`.
  app.patch("/api/list/:slug/prompts", async (c) => {
    const slug = c.req.param("slug");
    let body: Partial<Record<PromptKind, string>>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const updates: Partial<Record<PromptKind, string>> = {};
    for (const kind of PROMPT_KINDS) {
      const v = body[kind];
      if (v === undefined) continue;
      if (typeof v !== "string" || v.trim().length === 0) {
        return c.json({ error: `${kind} prompt must be a non-empty string` }, 400);
      }
      updates[kind] = v;
    }
    if (Object.keys(updates).length === 0) {
      return c.json({ error: "no prompt fields supplied" }, 400);
    }

    const updated = await store.updateListPrompts(slug, updates);
    if (!updated) return c.json({ error: "list not found" }, 404);
    return c.json({ list: listToJson(updated) });
  });

  // POST /api/list/:slug/refresh — kick off a refresh run.
  // sync=true blocks and returns the full run result; sync=false
  // (default) enqueues via setImmediate and returns {run_id,
  // status:'queued'}.
  app.post("/api/list/:slug/refresh", async (c) => {
    if (!runner) {
      return c.json({ error: "Refresh pipeline not configured" }, 503);
    }
    const slug = c.req.param("slug");
    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    let body: {
      sync?: boolean;
      include_removal_sweep?: boolean;
      max_candidates?: number;
    } = {};
    try {
      const raw = await c.req.text();
      if (raw) body = JSON.parse(raw);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const sync = body.sync === true;
    const includeRemovalSweep = body.include_removal_sweep !== false;
    let maxCandidates = DEFAULT_MAX_CANDIDATES;
    if (body.max_candidates !== undefined) {
      if (
        typeof body.max_candidates !== "number" ||
        body.max_candidates <= 0 ||
        body.max_candidates > MAX_MAX_CANDIDATES
      ) {
        return c.json(
          { error: `max_candidates must be a positive integer ≤ ${MAX_MAX_CANDIDATES}` },
          400,
        );
      }
      maxCandidates = Math.floor(body.max_candidates);
    }

    const runInput = {
      slug,
      trigger: "manual" as const,
      includeRemovalSweep,
      maxCandidates,
      requestId: c.req.header("x-request-id"),
    };

    if (sync) {
      const result = await runner.run(runInput);
      return c.json({
        run_id: result.runId,
        started_at: null,
        completed_at: result.completedAt.toISOString(),
        discovered: result.discovered,
        deduped: result.deduped,
        judged_accepted: result.judgedAccepted,
        judged_pending: result.judgedPending,
        judged_rejected: result.judgedRejected,
        removed: result.removed,
        cost_usd: result.costUsd,
        error: result.error,
      });
    }

    // Async: open the runs row up-front so the caller has a real id to
    // poll, then dispatch the rest via setImmediate. We piggyback on
    // the runner — it owns insertRun + completeRun, so we kick the
    // whole flow and the run_id only becomes available *after* runner
    // begins. To return a queryable id synchronously without
    // restructuring run.ts, the simpler shape is: insertRun directly,
    // resolve the id, then setImmediate the runner. But runner already
    // does insertRun itself. To avoid a double-insert, we accept that
    // the async-mode response carries `run_id: null` and the caller
    // polls `GET /api/list/:slug/runs` for the newest row. Tests that
    // need a concrete id should use sync=true.
    setImmediate(() => {
      runner.run(runInput).catch(() => {});
    });
    return c.json({ run_id: null, status: "queued" });
  });

  // POST /api/list/:slug/items/:id/decision — accept / reject / remove
  // a single item. Updates the item status and appends a
  // feedback_events row.
  app.post("/api/list/:slug/items/:id/decision", async (c) => {
    const slug = c.req.param("slug");
    const id = c.req.param("id");

    let body: { decision?: string; reason?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (body.decision !== "accept" && body.decision !== "reject" && body.decision !== "remove") {
      return c.json({ error: "decision must be one of accept|reject|remove" }, 400);
    }
    const reason = typeof body.reason === "string" ? body.reason : null;

    const list = await store.getList(slug);
    if (!list) return c.json({ error: "list not found" }, 404);

    const item = await store.getItem(slug, id);
    if (!item) return c.json({ error: "item not found" }, 404);

    const wasConfirmed = item.status === "confirmed";

    let nextStatus: ItemStatus;
    let verdict: FeedbackVerdict;
    let previouslyConfirmed = false;
    if (body.decision === "accept") {
      nextStatus = "confirmed";
      verdict = "positive";
    } else if (body.decision === "reject") {
      nextStatus = "rejected";
      verdict = "negative";
    } else {
      // remove: previously confirmed members get flagged so the negative
      // example block can annotate them on the next run.
      nextStatus = "removed";
      verdict = "negative";
      previouslyConfirmed = wasConfirmed;
    }

    const updated = await store.updateItemStatus(slug, id, nextStatus);
    if (!updated) return c.json({ error: "item not found" }, 404);

    await store.insertFeedback({
      slug,
      itemId: updated.id,
      verdict,
      reason,
      previouslyConfirmed,
    });

    return c.json({ item: itemToJson(updated) });
  });

  // DELETE /api/list/:slug — drop the list and all its rows.
  app.delete("/api/list/:slug", async (c) => {
    const slug = c.req.param("slug");
    const deleted = await store.deleteList(slug);
    if (!deleted) return c.json({ error: "list not found" }, 404);
    return c.json({ deleted: true, slug });
  });

  return app;
}
