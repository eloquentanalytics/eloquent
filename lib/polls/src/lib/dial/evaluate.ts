import {
  createSession,
  registerProposer,
  submitProposal,
  buildToolsFromTransitions,
} from "dialai";
import type {
  MachineDefinition,
  ProposerContext,
  ProposerStrategyResult,
  TransitionDefinition,
  Proposal,
} from "dialai";
import { callLlmWithTools, NoToolCallError } from "./queue-llm-wrapper.js";
import type { PresetProposer } from "./presets.js";
import { getPreset, DEFAULT_PRESET, DEFAULT_BATCH_SIZE } from "./presets.js";
import { tallyVotes } from "./tally.js";
import type { TallyResult } from "./tally.js";

// ---------- Interfaces ----------

export interface VoteResult {
  model_id: string;
  success: boolean;
  chosen_option: string | null;
  transition: string;
  latency_ms: number;
  estimated_cost: number;
  error: string | null;
}

export interface PollResult {
  status: "success" | "partial" | "failed";
  outcome: string;
  poll_type: string;
  preset: string;
  gateId: string;
  dialSessionId: string;
  votes: VoteResult[];
  tally: TallyResult;
  models_requested: number;
  models_succeeded: number;
  models_failed: number;
  models_skipped: number;
  early_terminated: boolean;
  termination_reason: string | null;
  confidence_threshold: number;
  max_cost_usd: number;
  timing: { gather_ms: number; total_ms: number };
  costs: { total_estimated_cost: number };
  theme?: string;
}

// ---------- Static machine ----------

export const EP_POLL_MACHINE: MachineDefinition = {
  machineName: "eloquentpolls",
  initialState: "pending",
  goalState: "resolved",
  states: {
    pending: {
      prompt: "Vote on the poll question by calling the vote tool with your chosen option.",
      transitions: {
        vote: {
          target: "resolved",
          description: "Cast a vote for one of the provided options",
          parameters: {
            type: "object",
            properties: {
              choice: {
                type: "string",
                maxLength: 200,
                description: "Your chosen option text (must match one of the provided options)",
              },
            },
            required: ["choice"],
          },
        } as TransitionDefinition,
      },
    },
    resolved: {},
  },
};

// ---------- Proposer strategy ----------

function buildProposerStrategy(modelId: string, question: string, options: string[]) {
  return async (_ctx: ProposerContext): Promise<ProposerStrategyResult> => {
    const sysMsg = "You are a poll voter. Read the question carefully and vote for the option you believe is most correct by calling the corresponding vote tool. Call exactly one tool.";

    // Build tools with dynamic choice enum from options
    const voteTransition: TransitionDefinition = {
      target: "resolved",
      description: "Cast a vote for one of the provided options",
      parameters: {
        type: "object",
        properties: {
          choice: {
            type: "string",
            maxLength: 200,
            description: "Your chosen option text",
            enum: options,
          },
        },
        required: ["choice"],
      },
    };

    const tools = buildToolsFromTransitions({ vote: voteTransition });

    const start = Date.now();
    try {
      const result = await callLlmWithTools(modelId, sysMsg, question, tools!);
      const latencyMsec = Date.now() - start;

      const choice = (result.arguments as Record<string, unknown>)?.choice as string | undefined;

      return {
        transitionName: "vote",
        toState: "resolved",
        reasoning: result.reasoning || "",
        metaJson: { choice: choice ?? null },
        latencyMsec,
        numInputTokens: result.usage?.prompt_tokens,
        numOutputTokens: result.usage?.completion_tokens,
      };
    } catch (err) {
      const latencyMsec = Date.now() - start;

      if (err instanceof NoToolCallError) {
        return {
          transitionName: "vote",
          toState: "resolved",
          reasoning: err.content || "",
          metaJson: { toolCallFailed: true },
          latencyMsec,
          numInputTokens: err.usage?.prompt_tokens,
          numOutputTokens: err.usage?.completion_tokens,
        };
      }
      throw err;
    }
  };
}

// ---------- Cost estimation ----------

function estimateCost(inputTokens?: number, outputTokens?: number): number {
  const inputCostPer1k = 0.003;
  const outputCostPer1k = 0.015;
  const inp = inputTokens ?? 0;
  const out = outputTokens ?? 0;
  return (inp / 1000) * inputCostPer1k + (out / 1000) * outputCostPer1k;
}

// ---------- Early termination (pure function) ----------

export interface TerminationCheck {
  shouldTerminate: boolean;
  reason: "mathematical_lock" | "confidence" | "budget" | null;
}

export function checkTermination(
  proposals: { metaJson?: Record<string, unknown>; numInputTokens?: number; numOutputTokens?: number }[],
  options: string[],
  confidenceThreshold: number,
  maxCostUsd: number,
  totalModels: number,
): TerminationCheck {
  // Count votes per option
  const voteCounts: Record<string, number> = {};
  for (const opt of options) voteCounts[opt] = 0;
  let validVotes = 0;

  for (const p of proposals) {
    const choice = p.metaJson?.choice as string | undefined;
    const toolCallFailed = p.metaJson?.toolCallFailed as boolean | undefined;
    if (choice && !toolCallFailed && choice in voteCounts) {
      voteCounts[choice]++;
      validVotes++;
    }
  }

  const remaining = totalModels - proposals.length;
  const counts = Object.values(voteCounts);
  const maxCount = Math.max(...counts, 0);

  if (maxCount === 0) {
    return { shouldTerminate: false, reason: null };
  }

  // Find leader(s)
  const leaders = Object.entries(voteCounts).filter(([, c]) => c === maxCount);

  // 1. Mathematical certainty: leader's margin > remaining for all other options
  if (leaders.length === 1) {
    const leaderVotes = maxCount;
    let locked = true;
    for (const [opt, count] of Object.entries(voteCounts)) {
      if (opt === leaders[0][0]) continue;
      if (leaderVotes - count <= remaining) {
        locked = false;
        break;
      }
    }
    if (locked) {
      return { shouldTerminate: true, reason: "mathematical_lock" };
    }
  }

  // 2. Confidence threshold: worst-case leader share > threshold
  if (leaders.length === 1) {
    const worstCaseDenominator = validVotes + remaining;
    if (worstCaseDenominator > 0) {
      const worstCaseLeaderShare = maxCount / worstCaseDenominator;
      if (worstCaseLeaderShare > confidenceThreshold) {
        return { shouldTerminate: true, reason: "confidence" };
      }
    }
  }

  // 3. Budget cap (skip when maxCostUsd is 0 — free themes have no real cost)
  if (maxCostUsd > 0) {
  let cumulativeCost = 0;
  for (const p of proposals) {
    cumulativeCost += estimateCost(p.numInputTokens, p.numOutputTokens);
  }

  if (cumulativeCost >= maxCostUsd) {
    const isTied = leaders.length > 1;
    if (!isTied) {
      return { shouldTerminate: true, reason: "budget" };
    }
    // If tied and no remaining models, must terminate
    if (remaining === 0) {
      return { shouldTerminate: true, reason: "budget" };
    }
    // Otherwise allow one more model to break the tie
  }
  } // end maxCostUsd > 0

  return { shouldTerminate: false, reason: null };
}

// ---------- Shuffle helper ----------

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Main poll runner ----------

export async function runPoll(
  question: string,
  options: string[],
  pollType: string = "fptp",
  presetName?: string,
  confidenceThreshold: number = 0.95,
  maxCostUsd: number = 1.0,
  proposerOverride?: PresetProposer[],
  theme?: string,
): Promise<PollResult> {
  const effectivePreset = presetName || DEFAULT_PRESET;
  const proposers = proposerOverride ?? (await getPreset(effectivePreset)).proposers;
  const gateId = EP_POLL_MACHINE.machineName;
  const totalModels = proposers.length;

  const totalStart = Date.now();

  // Create DIAL session with poll metadata
  const session = await createSession(EP_POLL_MACHINE, {
    question,
    options,
    confidence_threshold: confidenceThreshold,
    max_cost_usd: maxCostUsd,
    total_models: totalModels,
    ...(theme ? { theme } : {}),
  });
  const sid = session.sessionId.slice(0, 8);

  // Shuffle roster randomly
  const shuffledProposers = shuffle(proposers);

  // Register all proposers with unique IDs
  const proposerEntries: { specialistId: string; modelId: string }[] = [];
  for (const p of shuffledProposers) {
    const uniqueId = `${p.specialistId}-${sid}`;
    proposerEntries.push({ specialistId: uniqueId, modelId: p.modelId });
    await registerProposer({
      specialistId: uniqueId,
      machineName: EP_POLL_MACHINE.machineName,
      strategyFn: buildProposerStrategy(p.modelId, question, options),
    });
  }

  // Batched dispatch loop
  const gatherStart = Date.now();
  const allVotes: VoteResult[] = [];
  const allProposals: { metaJson?: Record<string, unknown>; numInputTokens?: number; numOutputTokens?: number }[] = [];
  let earlyTerminated = false;
  let terminationReason: string | null = null;
  const batchSize = DEFAULT_BATCH_SIZE;
  let batchIndex = 0;

  while (batchIndex < proposerEntries.length) {
    const batch = proposerEntries.slice(batchIndex, batchIndex + batchSize);

    // Submit batch concurrently
    const batchResults = await Promise.all(
      batch.map(async (entry) => {
        try {
          const proposal = await submitProposal({
            sessionId: session.sessionId,
            specialistId: entry.specialistId,
            roundId: session.currentRoundId,
          });

          const choice = (proposal.metaJson?.choice as string) ?? null;
          const toolCallFailed = proposal.metaJson?.toolCallFailed as boolean | undefined;

          allProposals.push({
            metaJson: proposal.metaJson,
            numInputTokens: proposal.numInputTokens,
            numOutputTokens: proposal.numOutputTokens,
          });

          return {
            model_id: entry.modelId,
            success: true,
            chosen_option: toolCallFailed ? null : choice,
            transition: "vote",
            latency_ms: proposal.latencyMsec ?? 0,
            estimated_cost: estimateCost(proposal.numInputTokens, proposal.numOutputTokens),
            error: null,
          } as VoteResult;
        } catch (err) {
          return {
            model_id: entry.modelId,
            success: false,
            chosen_option: null,
            transition: "vote",
            latency_ms: 0,
            estimated_cost: 0,
            error: err instanceof Error ? err.message : String(err),
          } as VoteResult;
        }
      }),
    );

    allVotes.push(...batchResults);
    batchIndex += batchSize;

    // Check early termination after each batch
    const check = checkTermination(allProposals, options, confidenceThreshold, maxCostUsd, totalModels);
    if (check.shouldTerminate) {
      earlyTerminated = true;
      terminationReason = check.reason;
      break;
    }
  }

  const gatherEnd = Date.now();

  // Calculate models_skipped
  const modelsSkipped = totalModels - allVotes.length;

  // Tally votes
  const tally = tallyVotes(pollType, allVotes, options);

  const totalEnd = Date.now();
  const gatherMs = gatherEnd - gatherStart;
  const totalMs = totalEnd - totalStart;

  const totalCost = allVotes.reduce((sum, r) => sum + r.estimated_cost, 0);
  const succeeded = allVotes.filter((r) => r.success).length;
  const failed = allVotes.filter((r) => !r.success).length;

  let outcome: string;
  if (tally.winning_option) {
    outcome = tally.winning_option;
  } else if (tally.is_tie) {
    outcome = "tie";
  } else {
    outcome = "no_votes";
  }

  // If not early terminated and roster exhausted, set reason
  if (!earlyTerminated) {
    terminationReason = "roster_exhausted";
  }

  return {
    status: succeeded >= 2 ? "success" : (succeeded >= 1 ? "partial" : "failed"),
    outcome,
    poll_type: pollType,
    preset: effectivePreset,
    gateId,
    dialSessionId: session.sessionId,
    votes: allVotes,
    tally,
    models_requested: totalModels,
    models_succeeded: succeeded,
    models_failed: failed,
    models_skipped: modelsSkipped,
    early_terminated: earlyTerminated,
    termination_reason: terminationReason,
    confidence_threshold: confidenceThreshold,
    max_cost_usd: maxCostUsd,
    timing: { gather_ms: gatherMs, total_ms: totalMs },
    costs: {
      total_estimated_cost: Math.round(totalCost * 1000000) / 1000000,
    },
    ...(theme ? { theme } : {}),
  };
}
