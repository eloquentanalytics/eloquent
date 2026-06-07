# surface:machine_readable_reputation_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `machine_readable_reputation_surface` |
| category | speculative |
| user_types | coding_agent |

### description

Aggregate service metrics including uptime, success rate, average latency and cost

### user_story

As a risk-aware agent, I read /api/reputation and per-model stats before delegating work so I can defer or reroute when success rates or latency look bad, because I treat this API like an SLO dashboard for automation.

### artifacts

- GET /api/reputation
- GET /api/reputation/models

### detection_rule

GET request to /api/reputation or /api/reputation/models

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/machine_readable_reputation_surface.md` (this file) |
| impl | `src/surfaces/machine_readable_reputation_surface.ts` |
| test | `test/surfaces/machine-readable-reputation-surface.test.ts` |
| task | project:eloquent port task 53 |
| upstream | `../../../eloquentsurfaces/src/surfaces/machine_readable_reputation_surface.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
