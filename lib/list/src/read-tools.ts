/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the read-side surface of the list service: pure
 * normalization, the dedup string prefilter, parse helpers, and
 * few-shot example-block assembly. Sibling services may import this
 * module and call these in-process; none of them write state (any DB
 * read against the shared Postgres is SELECT-only by cross-schema
 * grant).
 *
 * Canonical implementations live in src/lib/*; this module is the
 * stable read-side entry point (`eloquentlist/read-tools`).
 */
export { normalize, sharesSubstring } from "./lib/normalize.js";

export { prefilter, parseDedupPairJson } from "./lib/dedup.js";

export { parseDiscoveryJson } from "./lib/discover.js";

export { assembleExampleBlocks } from "./lib/example-block.js";
export type {
  ExampleEntry,
  AssembleOptions,
  AssembledBlocks,
} from "./lib/example-block.js";
