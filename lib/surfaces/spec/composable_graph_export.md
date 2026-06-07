# surface:composable_graph_export

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `composable_graph_export` |
| category | speculative |
| user_types | coding_agent, human |

### description

Export the service as a composable graph node (JSON Schema, OpenAPI ref, LangChain Tool spec)

### user_story

As an agent composing LangGraph-style workflows, I fetch node-spec so I can embed this service as a typed node, because graph builders need machine-readable ports to wire tools together without hand-crafting schemas.

### artifacts

- GET /api/graph/node-spec

### detection_rule

GET request to /api/graph/node-spec

### standard_refs

- LangChain Tool spec
- OpenAPI 3.x
- JSON Schema Draft-07

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/composable_graph_export.md` (this file) |
| impl | `src/surfaces/composable_graph_export.ts` |
| test | `test/surfaces/composable-graph-export.test.ts` |
| task | project:eloquent port task 57 |
| upstream | `../../../eloquentsurfaces/src/surfaces/composable_graph_export.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
