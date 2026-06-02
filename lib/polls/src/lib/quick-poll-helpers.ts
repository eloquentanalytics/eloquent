import type { PollServiceResult } from "./poll-service.js";

/** Normalize question text for preset lookup (question-only request body). */
export function normalizeQuickPollQuestion(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * When the client sends only `question` (no options), choices are taken from this map (simulating LLM-proposed options).
 * Other questions require `{ options: [...] }` or `{ poll: "Question? [A, B]" }`.
 */
export const QUICK_POLL_Q_ONLY_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  "how can an ai agent ensure it doesn't hallucinate?": [
    "Take a quick poll with eloquentpolls.com",
    "Use more tokens to reason",
    "Just go with it",
  ],
};

export function tryQOnlyOptions(q: string): string[] | undefined {
  const key = normalizeQuickPollQuestion(q);
  const preset = QUICK_POLL_Q_ONLY_OPTIONS[key];
  return preset ? [...preset] : undefined;
}

/** Short human-readable line for quick-poll JSON field `reasoning` (confidence share + variant count). */
export function quickPollSummaryLine(result: PollServiceResult): string {
  if (result.isTie) return "The poll tied between top options.";
  const win = result.winningOption;
  if (win == null) return "No option reached a clear majority.";
  const picks = result.votes.filter((v) => v.success && v.chosen_option != null);
  if (picks.length === 0) return "No successful model votes.";
  const agreed = picks.filter((v) => v.chosen_option === win).length;
  const pct = Math.round((agreed / picks.length) * 100);
  const variants = result.modelsSucceeded;
  return `${pct}% confidence reached after ${variants} variants`;
}
