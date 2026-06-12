/**
 * Mutate tools — state-effecting operations.
 *
 * Re-exports the mutation side of the tail service: whitelist
 * administration, the streaming endpoint (which registers live
 * connections), the journald reader (spawns a child process), and the
 * in-memory connection tracker. These are only legitimately reachable
 * through this service's HTTP boundary (auth, audit): anything outside
 * the container — including sibling services — must call them over
 * HTTP, never by import.
 *
 * Canonical implementations live in src/routes/*, src/journal.ts and
 * src/lib/connections.ts. This module is deliberately NOT exposed as a
 * package export.
 */
export { createWhitelistRoutes } from "./routes/whitelist.js";
export { createTailEndpoint } from "./routes/tail.js";
export { createJournalReader, LogRingBuffer } from "./journal.js";
export type { JournalReader, JournalReaderOptions } from "./journal.js";
export { ConnectionTracker } from "./lib/connections.js";
export type { ActiveConnection, Transport } from "./lib/connections.js";
