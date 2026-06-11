# 0002 — polls migrates fully onto lib/surfaces and the trinity layout

**Status:** accepted (owner-ratified 2026-06-11)

## Context

polls predates the monorepo and was the codebase lib/surfaces was
extracted from. It still runs the original in-house surface registry
(~43 local surface modules, ~4,200 LOC under `lib/polls/src/surfaces/`)
rather than the extracted library, and keeps a pre-monorepo stack: its
own Dockerfile (node:20) vs the repo image (node:22), nested
`packages/eloquentpolls` package, `tests/` instead of `test/`, no
`spec/`, drizzle migrations, and shared code imported from the
published npm package `dialai` instead of the repo's `file:../`
convention.

## Decision

Full migration, not exemption. polls adopts: the eloquentsurfaces
registry (porting its ~43 local surface modules), the surfaces auth
module (decision 0001), the trinity layout (`spec/` + `test/` + `src/`),
and the repo's `file:../surfaces` dependency convention. Its
per-service Dockerfile is deleted in favor of the shared image.

## Consequences

- This is the largest single work item in the consistency program. It
  runs as its own project after the six-service auth adoption: spec
  written first (polls currently has none), then the module port,
  batched in parallel (the 43 surface modules are near-independent).
- `packages/eloquentpolls` (publishable SDK referenced by three of
  polls' surfaces) needs a disposition decided during the migration
  spec: keep as nested package or extract to repo level.
- The `dialai` npm dependency is replaced or vendored; polls stops
  being the one service pulling shared code from the public registry.
- Migration order within polls follows trinity grammar: spec commits,
  then test, then src, one unit per commit.
