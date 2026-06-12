/**
 * Mutate tools — state-effecting operations.
 *
 * The worker-pool routes (create / update / decommission, with their
 * reads interleaved in the same factory) effect state and are only
 * legitimately reachable through this service's HTTP boundary (auth,
 * audit): anything outside the container — including sibling services
 * — must call them over HTTP, never by import.
 */
export { createWorkerRoutes } from "./routes/workers.js";
export type { WorkerRouteDeps } from "./routes/workers.js";
