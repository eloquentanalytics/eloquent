import type { RunConfig, EvalReport, AgentResult } from "./types.js";
import { runGenerator } from "./generator.js";
import { runEvaluator } from "./evaluator.js";
import { log, logCost, formatDuration, saveArtifact } from "./utils.js";
import { startDevServer, killDevServer } from "./server.js";

export interface LoopResult {
  passed: boolean;
  iterations: number;
  evalReports: EvalReport[];
  totalCostUsd: number;
  totalDurationMs: number;
}

export async function runLoop(
  config: RunConfig,
  spec: string
): Promise<LoopResult> {
  const evalReports: EvalReport[] = [];
  let totalCostUsd = 0;
  const loopStart = Date.now();

  // Start dev server
  await startDevServer(config.port, config.cwd);

  try {
    let lastEvalReport: EvalReport | undefined;

    for (let i = 0; i < config.maxIterations; i++) {
      log("loop", `\n${"=".repeat(60)}`);
      log("loop", `Iteration ${i + 1} of ${config.maxIterations}`);
      log("loop", `${"=".repeat(60)}`);

      // Run generator
      const genResult: AgentResult = await runGenerator(
        config,
        spec,
        lastEvalReport
      );
      totalCostUsd += genResult.costUsd;
      logCost("Generator", genResult.costUsd);

      // Restart dev server to pick up code changes
      killDevServer();
      await startDevServer(config.port, config.cwd);

      // Run evaluator
      const { report, agentResult: evalAgentResult } = await runEvaluator(
        config,
        spec,
        i + 1
      );
      totalCostUsd += evalAgentResult.costUsd;
      logCost("Evaluator", evalAgentResult.costUsd);

      evalReports.push(report);
      lastEvalReport = report;

      log(
        "loop",
        `Iteration ${i + 1} result: ${report.passed ? "PASS" : "FAIL"} (${report.bugs.length} bugs)`
      );

      if (report.passed) {
        log("loop", "Evaluator PASSED! Stopping loop.");
        return {
          passed: true,
          iterations: i + 1,
          evalReports,
          totalCostUsd,
          totalDurationMs: Date.now() - loopStart,
        };
      }

      if (i < config.maxIterations - 1) {
        log(
          "loop",
          `${report.bugs.length} bug(s) found. Sending back to generator...`
        );
      }
    }

    log(
      "loop",
      `Max iterations (${config.maxIterations}) reached without passing.`
    );

    return {
      passed: false,
      iterations: config.maxIterations,
      evalReports,
      totalCostUsd,
      totalDurationMs: Date.now() - loopStart,
    };
  } finally {
    killDevServer();
  }
}
