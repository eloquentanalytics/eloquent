# surface:cost_aware_invocation

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `cost_aware_invocation` |
| category | emerging |
| user_types | coding_agent |

### description

Cost and latency estimation endpoint that returns estimates without calling LLMs

### user_story

As a budget-aware agent, I call GET /api/invoke/estimate before spending balance so I can compare presets and option counts, because I need cheap forecasts without invoking models.

### artifacts

- GET /api/invoke/estimate

### detection_rule

GET request to /api/invoke/estimate with query parameters

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/cost_aware_invocation.md` (this file) |
| impl | `src/surfaces/cost_aware_invocation.ts` |
| test | `test/surfaces/cost-aware-invocation.test.ts` |
| task | project:eloquent port task 64 |
| upstream | `../../../eloquentsurfaces/src/surfaces/cost_aware_invocation.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
