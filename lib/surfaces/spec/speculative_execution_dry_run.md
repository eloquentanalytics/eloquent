# surface:speculative_execution_dry_run

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `speculative_execution_dry_run` |
| category | speculative |
| user_types | coding_agent |

### description

Dry run mode for POST /api/invoke/dry-run that validates input and returns cost estimates without executing tools

### user_story

As a cautious agent, I POST /api/invoke/dry-run to validate payloads and see estimates so I do not burn credits on malformed invocations, because I want the same shape as real execution without model calls.

### artifacts

- POST /api/invoke/dry-run

### detection_rule

POST to /api/invoke/dry-run

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/speculative_execution_dry_run.md` (this file) |
| impl | `src/surfaces/speculative_execution_dry_run.ts` |
| test | `test/surfaces/speculative-execution-dry-run.test.ts` |
| task | project:eloquent port task 59 |
| upstream | `../../../eloquentsurfaces/src/surfaces/speculative_execution_dry_run.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
