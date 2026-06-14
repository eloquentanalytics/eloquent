// Removal sweep — SPEC §4.4.
//
// Periodically re-check confirmed items against the active removal
// prompt. Same supermajority rule as judging (§4.3): 3-of-3 "remove"
// votes with avg confidence ≥ acceptThreshold drops the item;
// anything else leaves it confirmed.
//
// The sweep is bounded by `batchSize` (LIST_REMOVAL_BATCH_SIZE,
// default 25) per run to cap cost. Items are selected by
// `last_checked_at ASC NULLS FIRST` (§4.4): never-checked items come
// first, then the least-recently-examined. After examining each item
// (whether removed or retained) the sweep stamps `last_checked_at =
// now()` via `store.stampRemovalSweepChecked`, rotating those items to
// the back so successive sweeps advance through the full confirmed set.
//
// Never throws — wraps and returns ok=false on unexpected failure.

import type { PollsClient, VoteOutcome } from "./polls-client.js";
import type { ListStore } from "./store.js";
import type { ItemRecord } from "../types.js";

export interface RemoveSweepInput {
  slug: string;
  batchSize: number;
  requestId?: string;
}

export interface RemoveSweepLogger {
  debug?(obj: unknown, msg?: string): void;
  info?(obj: unknown, msg?: string): void;
  warn?(obj: unknown, msg?: string): void;
  error?(obj: unknown, msg?: string): void;
}

export interface RemoveSweepDeps {
  store: ListStore;
  polls: PollsClient;
  /** LIST_JUDGE_PANEL_SIZE — same panel rule as §4.3. */
  panelSize: number;
  /** LIST_JUDGE_ACCEPT_THRESHOLD — confidence floor for the remove vote. */
  acceptThreshold: number;
  log?: RemoveSweepLogger;
}

export interface RemoveSweepOutcome {
  ok: boolean;
  checked: number;
  removed: number;
  costUsd: number;
  error?: string;
}

const SYSTEM_PROMPT =
  "You are one judge on a panel. Reply with ONLY JSON: " +
  "{remove: boolean, confidence: number 0..1, reasoning: string}. " +
  "No markdown fence.";

function buildItemLines(item: ItemRecord): string {
  const lines: string[] = [`Label: ${item.label}`];
  if (item.body && item.body.trim().length > 0) {
    lines.push(`Body: ${item.body}`);
  }
  if (item.sourceUrl && item.sourceUrl.trim().length > 0) {
    lines.push(`Source: ${item.sourceUrl}`);
  }
  return lines.join("\n");
}

function buildUserPrompt(removalPrompt: string, item: ItemRecord): string {
  return [
    removalPrompt,
    `Item:\n${buildItemLines(item)}`,
    "Should this item be removed?",
  ].join("\n\n");
}

/**
 * The polls-client envelope is fixed at {verdict, confidence,
 * reasoning} where verdict is "yes"|"no". For the removal sweep the
 * semantic field is `remove` (boolean) — but since we tell the model
 * to answer "yes = remove, no = keep" via the system + user prompts,
 * the on-the-wire field is still verdict. The polls client parses
 * verdict; we treat verdict="yes" as remove=true here.
 *
 * (Rationale: keeping a single envelope shape avoids forking the
 * polls-client parser. The model sees a remove-themed prompt; the
 * envelope it returns happens to use the same shape as judging.)
 */
function isRemoveVote(vote: VoteOutcome): boolean {
  return vote.verdict === "yes";
}

interface Tally {
  removeCount: number;
  keepCount: number;
  avgConfidence: number | null;
}

function tally(votes: VoteOutcome[]): Tally {
  if (votes.length === 0) {
    return { removeCount: 0, keepCount: 0, avgConfidence: null };
  }
  let removeCount = 0;
  let keepCount = 0;
  let confidenceSum = 0;
  for (const vote of votes) {
    if (isRemoveVote(vote)) removeCount += 1;
    else keepCount += 1;
    confidenceSum += vote.confidence;
  }
  return {
    removeCount,
    keepCount,
    avgConfidence: confidenceSum / votes.length,
  };
}

/**
 * Decide remove vs keep using the same supermajority rule as §4.3:
 * unanimous remove across the full panel AND avg confidence ≥ the
 * accept threshold. Anything else keeps the item. A degraded panel
 * (votes.length < panelSize) never removes — degrades safely.
 */
function shouldRemove(
  removeCount: number,
  totalVotes: number,
  avgConfidence: number | null,
  panelSize: number,
  acceptThreshold: number,
): boolean {
  if (totalVotes < panelSize) return false;
  if (removeCount !== panelSize) return false;
  if (avgConfidence === null) return false;
  return avgConfidence >= acceptThreshold;
}

export function createRemovalSweeper(deps: RemoveSweepDeps): {
  sweep(input: RemoveSweepInput): Promise<RemoveSweepOutcome>;
} {
  const { store, polls, panelSize, acceptThreshold, log } = deps;

  return {
    async sweep(input: RemoveSweepInput): Promise<RemoveSweepOutcome> {
      let checked = 0;
      let removed = 0;
      let costUsd = 0;

      try {
        const items = await store.listConfirmedForRemovalSweep(input.slug, input.batchSize);
        if (items.length === 0) {
          return { ok: true, checked: 0, removed: 0, costUsd: 0 };
        }

        const activePrompts = await store.getActivePrompts(input.slug);
        const removalPrompt = activePrompts.removal;
        if (!removalPrompt) {
          log?.warn?.(
            { slug: input.slug, requestId: input.requestId, candidates: items.length },
            "list.remove: active removal prompt missing — skipping sweep",
          );
          return { ok: true, checked: 0, removed: 0, costUsd: 0 };
        }

        // Track which item ids we actually examined this sweep so we can
        // stamp them all at the end in a single UPDATE (§4.4 rotation).
        const examinedIds: string[] = [];

        for (const item of items) {
          checked += 1;

          let votes: VoteOutcome[];
          try {
            votes = await polls.fanOut({
              systemPrompt: SYSTEM_PROMPT,
              userPrompt: buildUserPrompt(removalPrompt, item),
              requestId: input.requestId,
            });
          } catch (err) {
            // polls.fanOut is documented to never throw, but defend
            // against future regressions: log and skip this item
            // without aborting the rest of the batch.
            log?.warn?.(
              {
                slug: input.slug,
                itemId: item.id,
                error: err instanceof Error ? err.message : String(err),
                requestId: input.requestId,
              },
              "list.remove: polls fan-out threw — skipping item",
            );
            continue;
          }

          // Mark this item as examined regardless of the verdict below
          // so the stamp covers both removed and retained items.
          examinedIds.push(item.id);

          // Persist every vote regardless of outcome. The votes table
          // is keyed by candidate_id; removal-sweep votes don't have a
          // candidate row, so we skip the insertVote call here — votes
          // are only persisted in the judging path per the schema's
          // FK from votes.candidate_id → candidates.id. The aggregate
          // cost is still rolled up via the run.
          //
          // (If the schema later grows a polymorphic vote target —
          // candidate_id OR item_id — wire vote inserts in here.)
          for (const vote of votes) {
            costUsd += vote.costUsd;
          }

          const counts = tally(votes);

          if (votes.length < panelSize) {
            log?.warn?.(
              {
                slug: input.slug,
                itemId: item.id,
                panelSize,
                survivors: votes.length,
                requestId: input.requestId,
              },
              "list.remove: degraded panel — keeping item",
            );
          }

          if (
            shouldRemove(
              counts.removeCount,
              votes.length,
              counts.avgConfidence,
              panelSize,
              acceptThreshold,
            )
          ) {
            try {
              await store.updateItemStatus(input.slug, item.id, "removed");
              removed += 1;
              log?.info?.(
                {
                  slug: input.slug,
                  itemId: item.id,
                  removeCount: counts.removeCount,
                  avgConfidence: counts.avgConfidence,
                  requestId: input.requestId,
                },
                "list.remove: removed item",
              );
            } catch (err) {
              log?.warn?.(
                {
                  slug: input.slug,
                  itemId: item.id,
                  error: err instanceof Error ? err.message : String(err),
                  requestId: input.requestId,
                },
                "list.remove: updateItemStatus failed — item left confirmed",
              );
            }
          } else {
            log?.debug?.(
              {
                slug: input.slug,
                itemId: item.id,
                removeCount: counts.removeCount,
                keepCount: counts.keepCount,
                avgConfidence: counts.avgConfidence,
                requestId: input.requestId,
              },
              "list.remove: kept item",
            );
          }
        }

        // §4.4 rotation: stamp last_checked_at on every examined item
        // so successive sweeps advance to the next un-checked batch.
        // Fire-and-forget-safe: a stamp failure is non-fatal — the item
        // will simply be re-checked sooner than ideal (not a correctness
        // bug). Wrap in try/catch to keep the sweep result clean.
        if (examinedIds.length > 0) {
          try {
            await store.stampRemovalSweepChecked(input.slug, examinedIds, new Date());
          } catch (err) {
            log?.warn?.(
              {
                slug: input.slug,
                count: examinedIds.length,
                error: err instanceof Error ? err.message : String(err),
                requestId: input.requestId,
              },
              "list.remove: stampRemovalSweepChecked failed — items will be re-checked sooner",
            );
          }
        }

        return { ok: true, checked, removed, costUsd };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log?.error?.(
          { slug: input.slug, error: message, requestId: input.requestId },
          "list.remove: unexpected failure",
        );
        return {
          ok: false,
          checked,
          removed,
          costUsd,
          error: message,
        };
      }
    },
  };
}
