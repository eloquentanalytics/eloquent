# surface:schema_first_routing_descriptions

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `schema_first_routing_descriptions` |
| category | emerging |
| user_types | coding_agent |

### description

Enhanced OpenAPI with x-agent-hints and machine-readable routing descriptions

### user_story

As a planner agent, I read routing-descriptions.json for per-route cost and latency hints so I pick the right endpoint before spending credits, because I need machine-readable guidance denser than prose docs.

### artifacts

- GET /api/routing-descriptions.json

### detection_rule

GET request to /api/routing-descriptions.json

### standard_refs

- OpenAPI 3.x
- x-agent-hints

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/schema_first_routing_descriptions.md` (this file) |
| impl | `src/surfaces/schema_first_routing_descriptions.ts` |
| test | `— (port test from upstream)` |
| task | project:eloquent port task 51 |
| upstream | `../../../eloquentsurfaces/src/surfaces/schema_first_routing_descriptions.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
