import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RunConfig, AgentResult, EvalReport, EvalBug } from "./types.js";
import { MODEL_IDS } from "./types.js";
import { log, saveArtifact } from "./utils.js";

const SYSTEM_PROMPT_SUFFIX = `

You are a rigorous QA engineer evaluating an implementation for EloquentPoll.

Your job:
1. Review the code changes against the spec
2. Test API endpoints using curl via Bash
3. Use the Playwright MCP browser tools to navigate the running app and test UI features
4. Check that existing tests still pass (run npm test via Bash)
5. Look for bugs, regressions, and missing functionality

The dev server is running and accessible. Use it to verify behavior.

Output your evaluation as a structured markdown report with EXACTLY these sections:

## Overall: PASS
or
## Overall: FAIL

## Bugs
- [critical] Description of critical bug (file:line if applicable)
- [major] Description of major bug
- [minor] Description of minor bug

## Suggestions
- Optional improvement suggestions (not blocking)

If there are no bugs, write "None" under ## Bugs.
If there are no suggestions, write "None" under ## Suggestions.

Be strict but fair. Only PASS if all acceptance criteria are met and no critical/major bugs exist.
`;

export async function runEvaluator(
  config: RunConfig,
  spec: string,
  iteration: number
): Promise<{ report: EvalReport; agentResult: AgentResult }> {
  log("evaluator", `Starting evaluator (iteration ${iteration})...`);

  const prompt = `Evaluate the current state of the EloquentPoll codebase against the following spec.
The dev server is running at http://localhost:${config.port} with E2E_TEST_MODE=true.

## Spec
${spec}

Test each acceptance criterion. Use curl for API tests and the browser tools for UI tests.
Run \`npm test\` to verify existing tests pass.
Write your evaluation report.`;

  const q = query({
    prompt,
    options: {
      model: MODEL_IDS[config.model],
      tools: ["Read", "Glob", "Grep", "Bash"],
      maxTurns: 50,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      cwd: config.cwd,
      mcpServers: {
        playwright: {
          type: "stdio",
          command: "npx",
          args: ["@playwright/mcp@latest"],
        },
      },
    },
  });

  let result: AgentResult | null = null;

  for await (const message of q) {
    if (message.type === "assistant") {
      const content = message.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "text" && block.text) {
            log("evaluator", block.text.slice(0, 120) + (block.text.length > 120 ? "..." : ""));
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
        log("evaluator", `Evaluator ended: ${message.subtype} - ${errors.join(", ")}`);
        result = {
          output: `Evaluator ended with ${message.subtype}: ${errors.join(", ")}`,
          costUsd: message.total_cost_usd,
          durationMs: message.duration_ms,
          numTurns: 0,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        };
      }
    }
  }

  if (!result) throw new Error("Evaluator produced no result");

  saveArtifact(config.artifactsDir, `eval-${iteration}.md`, result.output);
  log("evaluator", `Cost: $${result.costUsd.toFixed(4)}, Turns: ${result.numTurns}`);

  const report = parseEvalReport(result.output, iteration);
  return { report, agentResult: result };
}

function parseEvalReport(raw: string, iteration: number): EvalReport {
  const passed = /##\s*Overall:\s*PASS/i.test(raw);
  const bugs: EvalBug[] = [];
  const suggestions: string[] = [];

  let section = "";
  for (const line of raw.split("\n")) {
    if (/^##\s*Bugs/i.test(line)) {
      section = "bugs";
    } else if (/^##\s*Suggestions/i.test(line)) {
      section = "suggestions";
    } else if (/^##\s/.test(line)) {
      section = "";
    } else if (section === "bugs" && line.trim().startsWith("-")) {
      const match = line.match(
        /^\s*-\s*\[(critical|major|minor)\]\s*(.*)/i
      );
      if (match) {
        const severity = match[1].toLowerCase() as EvalBug["severity"];
        const rest = match[2].trim();
        const locMatch = rest.match(/\(([^)]+:\d+)\)/);
        bugs.push({
          severity,
          description: rest.replace(/\([^)]+:\d+\)/, "").trim(),
          location: locMatch ? locMatch[1] : undefined,
        });
      }
    } else if (section === "suggestions" && line.trim().startsWith("-")) {
      const text = line.trim().replace(/^-\s*/, "");
      if (text.toLowerCase() !== "none") {
        suggestions.push(text);
      }
    }
  }

  return { passed, iteration, raw, bugs, suggestions };
}
