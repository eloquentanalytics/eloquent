import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RunConfig, AgentResult, Spec } from "./types.js";
import { MODEL_IDS } from "./types.js";
import { log, saveArtifact } from "./utils.js";

const SYSTEM_PROMPT = `You are a software architect planning changes to the EloquentPoll codebase.

EloquentPoll is a web app built with Hono (Node.js), Drizzle ORM (PostgreSQL), and vanilla JS/HTML frontend. It lets users create AI-powered polls where multiple LLMs vote on questions.

Your job:
1. Read the existing codebase to understand the current architecture
2. Expand the user's request into a detailed implementation spec
3. Define clear acceptance criteria that can be verified programmatically
4. Write a test plan describing how to verify each criterion

Output your spec as a structured markdown document with these sections:
## Summary
One paragraph describing what will be built.

## Changes
List every file that needs to be created or modified, with a description of what changes.

## Acceptance Criteria
Numbered list of specific, testable criteria. Each should be verifiable by either:
- Hitting an API endpoint and checking the response
- Navigating the app in a browser and checking UI state
- Reading the code to verify structure

## Test Plan
For each acceptance criterion, describe the exact steps to verify it.
`;

export async function runPlanner(config: RunConfig): Promise<Spec> {
  log("planner", "Starting planner agent...");

  const q = query({
    prompt: `Analyze the EloquentPoll codebase and create a detailed implementation spec for the following request:\n\n${config.prompt}`,
    options: {
      model: MODEL_IDS[config.model],
      tools: ["Read", "Glob", "Grep"],
      maxTurns: 30,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      cwd: config.cwd,
    },
  });

  let result: AgentResult | null = null;

  for await (const message of q) {
    if (message.type === "assistant") {
      const content = message.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "text" && block.text) {
            log("planner", block.text.slice(0, 120) + (block.text.length > 120 ? "..." : ""));
          }
        }
      }
    } else if (message.type === "result") {
      if (message.subtype === "success") {
        result = {
          output: message.result,
          costUsd: message.total_cost_usd,
          durationMs: message.duration_ms,
          numTurns: message.num_turns,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        };
      } else {
        throw new Error(
          `Planner failed: ${message.subtype} - ${("errors" in message ? message.errors : []).join(", ")}`
        );
      }
    }
  }

  if (!result) throw new Error("Planner produced no result");

  const specPath = saveArtifact(config.artifactsDir, "spec.md", result.output);
  log("planner", `Spec saved to ${specPath}`);
  log("planner", `Cost: $${result.costUsd.toFixed(4)}, Turns: ${result.numTurns}`);

  return parseSpec(result.output, result);
}

function parseSpec(raw: string, agentResult: AgentResult): Spec {
  const acceptanceCriteria: string[] = [];
  const testPlan: string[] = [];

  let section = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("## Acceptance Criteria")) {
      section = "criteria";
    } else if (line.startsWith("## Test Plan")) {
      section = "testplan";
    } else if (line.startsWith("## ")) {
      section = "";
    } else if (section === "criteria" && /^\d+\./.test(line.trim())) {
      acceptanceCriteria.push(line.trim());
    } else if (section === "testplan" && /^\d+\./.test(line.trim())) {
      testPlan.push(line.trim());
    }
  }

  return { raw, acceptanceCriteria, testPlan };
}
