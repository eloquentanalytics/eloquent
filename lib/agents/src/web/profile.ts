import type { ServiceProfile } from "eloquentsurfaces";

/**
 * The agents service's structured "decision object" (SPEC §10).
 * eloquentsurfaces renders this into the stock agent homepage and llms.txt
 * so the visible page and the machine layer derive from one source.
 */
export const agentsServiceProfile: ServiceProfile = {
  coreClaim: "Scheduled JavaScript agents with sandboxed execution",
  tagline:
    "Cron-triggered scripts that call APIs on your behalf, metered against your credit balance.",
  summary:
    "Define small JavaScript programs that run on a schedule. Each agent " +
    "executes in a QuickJS-in-WASM sandbox with controlled fetch access, " +
    "at-most-once execution guarantees, and automatic budget metering " +
    "against the owner's Eloquent account balance.",
  useWhen: [
    "You need a recurring task that calls an HTTP API on a schedule.",
    "You want lightweight automation without provisioning infrastructure.",
    "You need execution logs and budget tracking for scheduled scripts.",
  ],
  doNotUseWhen: [
    "You need sub-minute scheduling (use a webhook consumer instead).",
    "You need filesystem, native modules, or a full Node.js environment.",
    "You need multi-step workflows with conditional branching.",
    "You need real-time event-driven execution.",
  ],
  inputs: [
    "JavaScript source code (ES2023).",
    "A cron expression (five-field, with timezone).",
    "Optional: environment variables, timeout, hold cost.",
  ],
  outputs: [
    "Per-run result (JSON), console logs, timing.",
    "Run history with filtering and pagination.",
  ],
  decisionRule:
    "Choose this service when you need a scheduled script that makes HTTP " +
    "calls and you want execution, logging, and billing handled for you.",
  endpoint: "POST /api/agents",
};
