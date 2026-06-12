/**
 * Mutate tools — state-effecting operations.
 *
 * Re-exports the mutation side of the agents service: the agent CRUD
 * route factory, the runs route factory (GET history routes
 * interleaved with the POST trigger route in one factory, so it is
 * re-exported rather than untangled), the scheduler loop, the sandbox
 * executor, and the outbound fetch bridge. These are only legitimately
 * reachable through this service's HTTP boundary (auth, audit):
 * anything outside the container — including sibling services — must
 * call them over HTTP, never by import.
 *
 * Canonical implementations live in src/lib/* and src/routes/*. This
 * module is deliberately NOT exposed as a package export.
 */
export { createAgentRoutes } from "./routes/agents.js";
export type { AgentRouteDeps } from "./routes/agents.js";
export { createRunRoutes } from "./routes/runs.js";
export type { RunRouteDeps } from "./routes/runs.js";

export {
  MutexSet,
  schedulerTick,
  crashRecovery,
  startScheduler,
} from "./lib/scheduler.js";
export type { SchedulerDeps } from "./lib/scheduler.js";

export { createSandboxExecutor } from "./lib/sandbox.js";
export type { SandboxExecutor, SandboxResult } from "./lib/sandbox.js";

export { createFetchBridge } from "./lib/fetch-bridge.js";
export type { FetchBridgeParams, DnsLookup } from "./lib/fetch-bridge.js";
