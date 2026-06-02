import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RunConfig, AgentResult, EvalReport } from "./types.js";
import { MODEL_IDS } from "./types.js";
import { log, saveArtifact } from "./utils.js";

const SYSTEM_PROMPT = `You are a senior full-stack developer implementing features for EloquentPoll.

EloquentPoll is built with:
- Backend: Hono (Node.js), TypeScript, Drizzle ORM, PostgreSQL
- Frontend: Vanilla JS, HTML, CSS (no framework)
- Module system: NodeNext (ESM with .js extensions in imports)
- Tests: Vitest

Rules:
1. Follow existing code patterns exactly
2. Use .js extensions in all TypeScript imports
3. Register new routes in src/app.ts
4. Do NOT modify test files unless the spec requires it
5. Run the existing tests after making changes to verify nothing is broken
6. Keep changes minimal and focused on the spec
`;

export async function runGenerator(
  config: RunConfig,
  spec: string,
  feedback?: EvalReport
): Promise<AgentResult> {
  const iteration = feedback ? feedback.iteration : 0;
  log("generator", `Starting generator (iteration ${iteration})...`);

  let prompt: string;

  if (feedback) {
    const bugList = feedback.bugs
      .map((b) => `- [${b.severity}] ${b.description}${b.location ? ` (${b.location})` : ""}`)
      .join("\n");
    const suggestionList = feedback.suggestions.map((s) => `- ${s}`).join("\n");

    prompt = `The evaluator found issues with your previous implementation. Fix them.

## Evaluator Report
${feedback.raw}

## Bugs to Fix
${bugList}

## Suggestions
${suggestionList}

## Original Spec
${spec}

Fix all bugs and re-run tests to verify.`;
  } else {
    prompt = `Implement the following spec for EloquentPoll. The dev server is running on port ${config.port} with E2E_TEST_MODE=true.

${spec}

After implementing, run \`npm test\` to verify existing tests still pass.`;
  }

  const q = query({
    prompt,
    options: {
      model: MODEL_IDS[config.model],
      tools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
      maxTurns: 80,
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
            log("generator", block.text.slice(0, 120) + (block.text.length > 120 ? "..." : ""));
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
        const errors = "errors" in message ? message.errors : [];
        log("generator", `Generator ended: ${message.subtype} - ${errors.join(", ")}`);
        result = {
          output: `Generator ended with ${message.subtype}: ${errors.join(", ")}`,
          costUsd: message.total_cost_usd,
          durationMs: message.duration_ms,
          numTurns: 0,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        };
      }
    }
  }

  if (!result) throw new Error("Generator produced no result");

  saveArtifact(
    config.artifactsDir,
    `generator-${iteration}.md`,
    result.output
  );
  log("generator", `Cost: $${result.costUsd.toFixed(4)}, Turns: ${result.numTurns}`);

  return result;
}
