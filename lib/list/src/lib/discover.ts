// Discovery phase of a list refresh run. See SPEC §4.1.
//
// Pipeline shape: load active prompts → assemble the "do not propose"
// block from confirmed items → assemble positive/negative few-shot
// blocks from recent feedback → compose system + user prompts → call
// `complete` with LIST_DISCOVERY_MODEL (one inference, not a polls
// fan-out — discovery is generative and benefits from a single strong
// model) → parse the JSON array → normalize each surviving label and
// insert a `candidates` row per row, capped at `maxCandidates`.
//
// Modeled after lookup's `assess.ts`: build a prompt, call complete,
// parse a JSON envelope, persist. The notable shape difference is that
// discovery returns an *array* of candidates rather than a single
// object, so the parser tolerates a leading markdown fence and then
// expects an array at the root.
//
// Never throws. Any error from steps 1–7 is captured into the
// `DiscoverOutcome.error` field with `ok: false`. The caller (the run
// orchestrator) records the failure on the `runs` row and moves on.

import type { JobsClient } from "./jobs-client.js";
import { assembleExampleBlocks, type ExampleEntry } from "./example-block.js";
import { normalize } from "./normalize.js";
import type { ListStore } from "./store.js";

export interface DiscoverInput {
  slug: string;
  runId: string;
  maxCandidates: number;
  requestId?: string;
}

export interface DiscoverDeps {
  store: ListStore;
  complete: JobsClient;
  /** LIST_DISCOVERY_MODEL — default `claude-sonnet-4` per SPEC §7. */
  model: string;
  /** LIST_PROMPT_POSITIVE_K — default `8` per SPEC §5.2. */
  positiveLimit: number;
  /** LIST_PROMPT_NEGATIVE_K — default `4` per SPEC §5.2. */
  negativeLimit: number;
  /** LIST_PROMPT_EXAMPLES_CHAR_BUDGET — default `2000` per SPEC §5.2. */
  charBudget: number;
  log?: {
    info: (o: object, msg: string) => void;
    warn: (o: object, msg: string) => void;
    error: (o: object, msg: string) => void;
  };
}

export interface DiscoveredCandidate {
  /** The `candidates.id` of the row that was inserted. */
  candidateId: string;
}

export interface DiscoverOutcome {
  ok: boolean;
  candidates: DiscoveredCandidate[];
  /**
   * Cost of the discovery `complete` call in USD. v1 always reports
   * `0` (lookup's assess.ts does the same — there is no per-model
   * price table yet).
   */
  costUsd: number;
  error?: string;
}

export interface Discoverer {
  /**
   * Run the discovery phase for one refresh run. Never throws; any
   * failure surfaces as `{ ok: false, error, candidates: [], costUsd:
   * 0 }`.
   */
  discover(input: DiscoverInput): Promise<DiscoverOutcome>;
}

// SPEC §4.1 step 1: how many confirmed items to surface in the
// "do not propose these" block. The spec literal is 20.
const DEDUP_CONTEXT_LIMIT = 20;

// SPEC §4.1 step 1: how many judge-rejected candidates to surface in the
// "things the user has rejected" block. The spec literal is 10.
const REJECTED_CONTEXT_LIMIT = 10;

const SYSTEM_PROMPT = [
  "You discover candidates for a curated list.",
  "",
  "Return ONLY a JSON array on a single response — no markdown fence, no preamble, no commentary.",
  'Each element must be an object: {"label": <string>, "body": <string|null>, "source_url": <string|null>}.',
  "",
  "Rules:",
  "- `label` is required and must be a non-empty string — the short human-readable name of the candidate.",
  "- `body` is optional; include a one-sentence description when useful, otherwise omit or null.",
  "- `source_url` is optional; include the URL you found the candidate at if you have one, otherwise omit or null.",
  "- Do not propose anything already on the list or already rejected (both blocks are provided).",
  "- Output the array directly. Do NOT wrap it in an object. Do NOT add explanatory text.",
].join("\n");

interface ParsedCandidate {
  label: string;
  body: string | null;
  sourceUrl: string | null;
}

/**
 * Parse the discovery model's response into an array of candidates.
 * Tolerates a leading/trailing markdown code fence even though the
 * system prompt forbids one (models add them occasionally). Drops
 * elements that are not objects or that lack a non-empty `label`.
 * Returns `null` only if the top-level value isn't a JSON array.
 */
export function parseDiscoveryJson(raw: string): ParsedCandidate[] | null {
  let s = raw.trim();
  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const out: ParsedCandidate[] = [];
  for (const raw of parsed) {
    if (typeof raw !== "object" || raw === null) continue;
    const o = raw as Record<string, unknown>;
    const label = typeof o.label === "string" ? o.label.trim() : "";
    if (label.length === 0) continue;
    const body =
      typeof o.body === "string" && o.body.trim().length > 0
        ? o.body.trim()
        : null;
    const sourceCandidate =
      typeof o.source_url === "string"
        ? o.source_url
        : typeof o.sourceUrl === "string"
          ? o.sourceUrl
          : "";
    const sourceUrl = sourceCandidate.trim().length > 0 ? sourceCandidate.trim() : null;
    out.push({ label, body, sourceUrl });
  }
  return out;
}

function formatDoNotProposeBlock(labels: string[]): string {
  if (labels.length === 0) return "";
  const lines = labels.map((l) => `- ${l}`);
  return `Things already on the list (do not propose these):\n${lines.join("\n")}`;
}

function formatJudgeRejectedBlock(
  rejected: { label: string; reason: string }[],
): string {
  if (rejected.length === 0) return "";
  const lines = rejected.map((r) =>
    r.reason.trim().length > 0 ? `- ${r.label} — ${r.reason}` : `- ${r.label}`,
  );
  return `Things the user has rejected (do not propose these):\n${lines.join("\n")}`;
}

function composeUserPrompt(args: {
  discoveryPrompt: string;
  doNotProposeBlock: string;
  judgeRejectedBlock: string;
  positiveBlock: string;
  negativeBlock: string;
  maxCandidates: number;
}): string {
  const sections: string[] = [args.discoveryPrompt.trim()];
  if (args.doNotProposeBlock.length > 0) sections.push(args.doNotProposeBlock);
  if (args.judgeRejectedBlock.length > 0) sections.push(args.judgeRejectedBlock);
  if (args.positiveBlock.length > 0) sections.push(args.positiveBlock);
  if (args.negativeBlock.length > 0) sections.push(args.negativeBlock);
  sections.push(
    `Return up to ${args.maxCandidates} candidates as a JSON array: [{"label": ..., "body": ..., "source_url": ...}]. JSON only.`,
  );
  return sections.join("\n\n");
}

export function createDiscoverer(deps: DiscoverDeps): Discoverer {
  const { store, complete, model, positiveLimit, negativeLimit, charBudget, log } = deps;

  return {
    async discover(input) {
      try {
        // Step 1: load active prompts. Discovery cannot run without a
        // discovery prompt — that's the user's instruction for *where*
        // and *how* to look.
        const active = await store.getActivePrompts(input.slug);
        const discoveryPrompt = active.discovery;
        if (!discoveryPrompt || discoveryPrompt.trim().length === 0) {
          throw new Error(`list "${input.slug}" has no active discovery prompt`);
        }

        // Step 2: build the "do not propose" block from top-N
        // confirmed items. We over-fetch and use the label only.
        const [confirmed, recentRejected] = await Promise.all([
          store.listConfirmedForDedup(input.slug, DEDUP_CONTEXT_LIMIT),
          store.listRecentRejectedCandidates(input.slug, REJECTED_CONTEXT_LIMIT),
        ]);
        const doNotProposeBlock = formatDoNotProposeBlock(
          confirmed.map((c) => c.label),
        );
        const judgeRejectedBlock = formatJudgeRejectedBlock(recentRejected);

        // Step 3: pull recent feedback. Over-fetch by 2x so the
        // assembler can drop items that overflow the char budget while
        // still landing on the configured K count.
        const [posEvents, negEvents] = await Promise.all([
          store.listRecentFeedback(input.slug, "positive", positiveLimit * 2),
          store.listRecentFeedback(input.slug, "negative", negativeLimit * 2),
        ]);

        const positiveExamples: ExampleEntry[] = posEvents.map((e) => ({
          label: e.item.label,
          reason: e.event.reason,
        }));
        const negativeExamples: ExampleEntry[] = negEvents.map((e) => ({
          label: e.item.label,
          reason: e.event.reason,
        }));

        // Step 4: assemble the few-shot blocks per SPEC §5.2.
        const assembled = assembleExampleBlocks({
          positiveExamples,
          negativeExamples,
          positiveLimit,
          negativeLimit,
          charBudget,
        });

        // Step 5: compose the system + user prompts.
        const userPrompt = composeUserPrompt({
          discoveryPrompt,
          doNotProposeBlock,
          judgeRejectedBlock,
          positiveBlock: assembled.positives,
          negativeBlock: assembled.negatives,
          maxCandidates: input.maxCandidates,
        });

        // Step 6: call complete. Single inference, single model.
        let result;
        try {
          result = await complete.chat({
            model,
            systemPrompt: SYSTEM_PROMPT,
            userPrompt,
            requestId: input.requestId,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.warn(
            { slug: input.slug, run_id: input.runId, err: msg },
            "discover_complete_call_failed",
          );
          return { ok: false, candidates: [], costUsd: 0, error: msg };
        }

        // Step 7: parse the JSON array. Drop malformed rows in the
        // parser; cap at maxCandidates here.
        const parsed = parseDiscoveryJson(result.content);
        if (!parsed) {
          log?.warn(
            {
              slug: input.slug,
              run_id: input.runId,
              content_preview: result.content.slice(0, 200),
            },
            "discover_parse_failed",
          );
          return {
            ok: false,
            candidates: [],
            costUsd: 0,
            error: "Model output did not match the expected JSON array envelope",
          };
        }
        const capped = parsed.slice(0, Math.max(0, input.maxCandidates));

        // Step 8: normalize each label and persist a candidate row.
        // Use the provider-reported model id when available so the
        // `candidates.discovered_by_model` column records the actual
        // model that ran rather than the alias.
        const discoveredByModel = result.modelReported ?? model;
        const inserted: DiscoveredCandidate[] = [];
        for (const row of capped) {
          const normalizedKey = normalize(row.label);
          const record = await store.insertCandidate({
            slug: input.slug,
            runId: input.runId,
            label: row.label,
            body: row.body,
            sourceUrl: row.sourceUrl,
            discoveredByModel,
            normalizedKey,
          });
          inserted.push({ candidateId: record.id });
        }

        log?.info(
          {
            slug: input.slug,
            run_id: input.runId,
            model: discoveredByModel,
            input_tokens: result.inputTokens,
            output_tokens: result.outputTokens,
            proposed: parsed.length,
            inserted: inserted.length,
          },
          "discover_recorded",
        );

        // Step 9: success. v1 cost is 0 until a price table lands —
        // same convention as lookup's assess.ts.
        return { ok: true, candidates: inserted, costUsd: 0 };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.error(
          { slug: input.slug, run_id: input.runId, err: msg },
          "discover_unhandled_error",
        );
        return { ok: false, candidates: [], costUsd: 0, error: msg };
      }
    },
  };
}
