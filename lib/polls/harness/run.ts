#!/usr/bin/env npx tsx
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RunConfig, RunSummary } from "./types.js";
import { generateRunId, ensureArtifactsDir, saveArtifact, log, logCost, formatDuration } from "./utils.js";
import { runPlanner } from "./planner.js";
import { runLoop } from "./loop.js";

function printUsage(): void {
  console.log(`
Usage: npx tsx harness/run.ts "<prompt>" [options]

Options:
  --model=<sonnet|opus>      Model to use (default: sonnet)
  --max-iterations=<n>       Max generator/evaluator iterations (default: 3)
  --port=<n>                 Dev server port (default: 3001)
  --help                     Show this help message

Examples:
  npx tsx harness/run.ts "add a /api/ping endpoint that returns {pong: true}"
  npx tsx harness/run.ts "add user profiles" --model=opus --max-iterations=5
`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string", default: "sonnet" },
      "max-iterations": { type: "string", default: "3" },
      port: { type: "string", default: "3001" },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    printUsage();
    process.exit(positionals.length === 0 && !values.help ? 1 : 0);
  }

  const prompt = positionals[0];
  const model = values.model as "sonnet" | "opus";
  if (model !== "sonnet" && model !== "opus") {
    console.error(`Invalid model: ${model}. Must be "sonnet" or "opus".`);
    process.exit(1);
  }

  const maxIterations = parseInt(values["max-iterations"]!, 10);
  const port = parseInt(values.port!, 10);
  const cwd = process.cwd();
  const runId = generateRunId();
  const artifactsDir = join(cwd, "harness", "artifacts", runId);

  ensureArtifactsDir(artifactsDir);

  const config: RunConfig = {
    prompt,
    model,
    maxIterations,
    port,
    cwd,
    runId,
    artifactsDir,
  };

  log("run", `Run ID: ${runId}`);
  log("run", `Prompt: ${prompt}`);
  log("run", `Model: ${model}, Max iterations: ${maxIterations}, Port: ${port}`);
  log("run", `Artifacts: ${artifactsDir}`);

  const totalStart = Date.now();
  let totalCost = 0;

  // Phase 1: Planner
  log("run", "\n--- Phase 1: Planning ---");
  const spec = await runPlanner(config);
  // Planner cost is tracked inside runPlanner

  // Phase 2-3: Generator ⇄ Evaluator loop
  log("run", "\n--- Phase 2-3: Generator ⇄ Evaluator Loop ---");
  const loopResult = await runLoop(config, spec.raw);
  totalCost += loopResult.totalCostUsd;

  // Summary
  const totalDuration = Date.now() - totalStart;
  const summary: RunSummary = {
    runId,
    prompt,
    model,
    iterations: loopResult.iterations,
    passed: loopResult.passed,
    totalCostUsd: totalCost,
    totalDurationMs: totalDuration,
    spec: spec.raw,
    evalReports: loopResult.evalReports,
  };

  saveArtifact(artifactsDir, "summary.json", JSON.stringify(summary, null, 2));

  console.log(`\n${"=".repeat(60)}`);
  console.log("HARNESS RUN COMPLETE");
  console.log(`${"=".repeat(60)}`);
  console.log(`Run ID:      ${runId}`);
  console.log(`Result:      ${loopResult.passed ? "PASS" : "FAIL"}`);
  console.log(`Iterations:  ${loopResult.iterations} / ${maxIterations}`);
  console.log(`Total cost:  $${totalCost.toFixed(4)}`);
  console.log(`Duration:    ${formatDuration(totalDuration)}`);
  console.log(`Artifacts:   ${artifactsDir}`);
  console.log(`${"=".repeat(60)}`);

  process.exit(loopResult.passed ? 0 : 1);
}

main().catch((err) => {
  console.error("Harness failed:", err);
  process.exit(1);
});
