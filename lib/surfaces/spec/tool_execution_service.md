# surface:tool_execution_service

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** declaration-only (no mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `tool_execution_service` |
| category | standard |
| user_types | coding_agent |

### description

Authenticated tool-execution service: checks balance, dispatches tool call, records usage

### user_story

As an authenticated agent, I POST to /api/invoke with a tool name and arguments so I can run backend tools on demand, because the service enforces balance checks and usage metering so I get predictable cost control and auditability.

### artifacts

- POST /api/invoke
- GET /api/results/:id

### detection_rule

POST request to /api/invoke with JSON body containing tool and args fields

### standard_refs

- OpenAPI 3.1

## Routing contract

- **shape:** declaration-only (no mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/tool_execution_service.md` (this file) |
| impl | `src/surfaces/tool_execution_service.ts` |
| test | `test/surfaces/poll-service.test.ts` |
| task | project:eloquent port task 66 |
| upstream | `../../../eloquentsurfaces/src/surfaces/tool_execution_service.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
