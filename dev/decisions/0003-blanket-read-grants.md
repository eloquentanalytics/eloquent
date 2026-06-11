# 0003 — Every service role may read every schema

**Status:** accepted (owner-ratified 2026-06-11)

## Context

The stated platform rule is "writes are isolated per service; reads
are open — every service can read everything." What `db/bootstrap.sql`
implements instead is a curated pairwise grant list (polls↔complete,
account↔polls/complete, account→each newer service), leaving several
schemas with zero foreign readers, two documented exceptions pointing
at code that no longer exists (tail's account-read justification), and
grants used by nothing (account's SELECT on polls and complete).

## Decision

Make the SQL match the stated rule. Every service role receives
`USAGE` + `SELECT` on every other service's schema, including `ALTER
DEFAULT PRIVILEGES` so future tables are covered. Write isolation is
unchanged: each role retains ALL on its own schema only. The pairwise
exception list and its per-grant documentation requirement are
retired.

## Consequences

- `db/bootstrap.sql` is rewritten to generate the grant matrix
  uniformly (role × schema loop) instead of hand-maintained pairs;
  idempotent on rerun as before.
- CLAUDE.md and the bootstrap header comment are updated to state the
  blanket-read rule; the "adding a GRANT requires a documentation
  entry" convention is removed.
- The stale documented exceptions disappear with the pairwise list.
- Applies to local (`dial`) and production (managed PG) via the normal
  bootstrap rerun; new roles added later inherit the matrix by being
  added to the loop.
