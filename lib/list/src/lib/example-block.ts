// Few-shot example block assembler. See SPEC §5.2.
//
// The discovery and judge prompts are templates with two
// interpolation points:
//
//   <positive_examples_block> — "Examples that belong on the list:" + lines
//   <negative_examples_block> — "Examples that do NOT belong on the list:" + lines
//
// This module turns a recency-ordered list of feedback events into
// those two strings, applying the per-section caps
// (LIST_PROMPT_POSITIVE_K, LIST_PROMPT_NEGATIVE_K) and the combined
// character budget (LIST_PROMPT_EXAMPLES_CHAR_BUDGET).
//
// Pure function — no I/O, no env reads. The caller (the run
// orchestrator) is responsible for loading feedback rows, sorting
// them by `created_at DESC`, and passing the env-driven limits in.

const POSITIVE_HEADER = "Examples that belong on the list:";
const NEGATIVE_HEADER = "Examples that do NOT belong on the list:";
const DEFAULT_REASON = "no reason given";

export interface ExampleEntry {
  label: string;
  reason: string | null;
}

export interface AssembleOptions {
  /** Newest first. Caller sorts by `feedback_events.created_at DESC`. */
  positiveExamples: ExampleEntry[];
  /** Newest first. */
  negativeExamples: ExampleEntry[];
  /** SPEC default 8 (LIST_PROMPT_POSITIVE_K). */
  positiveLimit: number;
  /** SPEC default 4 (LIST_PROMPT_NEGATIVE_K). */
  negativeLimit: number;
  /** SPEC default 2000 (LIST_PROMPT_EXAMPLES_CHAR_BUDGET), combined. */
  charBudget: number;
}

export interface AssembledBlocks {
  positives: string;
  negatives: string;
}

function formatLine(entry: ExampleEntry): string {
  const reason =
    entry.reason && entry.reason.trim().length > 0
      ? entry.reason.trim()
      : DEFAULT_REASON;
  return `- ${entry.label} — ${reason}`;
}

function renderBlock(header: string, lines: string[]): string {
  if (lines.length === 0) return "";
  return `${header}\n${lines.join("\n")}`;
}

function blockLength(header: string, lines: string[]): number {
  return renderBlock(header, lines).length;
}

function combinedLength(posLines: string[], negLines: string[]): number {
  const pos = blockLength(POSITIVE_HEADER, posLines);
  const neg = blockLength(NEGATIVE_HEADER, negLines);
  return pos + neg;
}

/**
 * Assemble the positive and negative example blocks for prompt
 * interpolation per SPEC §5.2.
 *
 * Rules:
 *  - Take up to `positiveLimit` positives and `negativeLimit`
 *    negatives off the front of the (newest-first) input arrays.
 *  - Format each as "- {label} — {reason or 'no reason given'}",
 *    one per line, no trailing newline.
 *  - The combined length of both rendered blocks (headers + lines)
 *    must not exceed `charBudget`. Oldest entries (the tail of each
 *    array, which we already trimmed to per-section limits) are
 *    dropped first to fit.
 *  - If both blocks together still exceed budget after dropping all
 *    but the most-recent entries, drop negatives first — positives
 *    are higher signal (SPEC §5.2: the prompt should still be
 *    dominated by positives).
 *  - An empty section returns "" (not the bare header).
 */
export function assembleExampleBlocks(opts: AssembleOptions): AssembledBlocks {
  const posLimit = Math.max(0, opts.positiveLimit);
  const negLimit = Math.max(0, opts.negativeLimit);

  // Step 1: apply the per-section count caps. Input is newest-first,
  // so slicing from the front keeps the most recent entries.
  const posLines = opts.positiveExamples.slice(0, posLimit).map(formatLine);
  const negLines = opts.negativeExamples.slice(0, negLimit).map(formatLine);

  // Step 2: shrink to fit the combined char budget by dropping oldest
  // entries from each block. The arrays are still newest-first, so
  // pop() removes the oldest. We alternate which block we shrink so a
  // huge positive doesn't starve the negatives; if either side hits
  // zero we drain only the other.
  let shrinkPositiveNext = false;
  while (combinedLength(posLines, negLines) > opts.charBudget) {
    if (posLines.length === 0 && negLines.length === 0) break;

    if (posLines.length === 0) {
      negLines.pop();
      continue;
    }
    if (negLines.length === 0) {
      posLines.pop();
      continue;
    }

    if (shrinkPositiveNext) {
      posLines.pop();
    } else {
      negLines.pop();
    }
    shrinkPositiveNext = !shrinkPositiveNext;
  }

  // Step 3: final tie-breaker — if we've drained both sides to a
  // single entry each and the combined render still overflows
  // (because one label is enormous), drop negatives first.
  while (
    combinedLength(posLines, negLines) > opts.charBudget &&
    negLines.length > 0
  ) {
    negLines.pop();
  }
  while (
    combinedLength(posLines, negLines) > opts.charBudget &&
    posLines.length > 0
  ) {
    posLines.pop();
  }

  return {
    positives: renderBlock(POSITIVE_HEADER, posLines),
    negatives: renderBlock(NEGATIVE_HEADER, negLines),
  };
}
