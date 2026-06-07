# surface:agent_homepage

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `agent_homepage` |
| category | standard |
| user_types | coding_agent |

### description

Agent-focused homepage listing discovery endpoints, tools, and registered surfaces

### user_story

As a coding agent, I fetch GET / to understand what this service exposes — discovery endpoints, available tools, and interaction surfaces — so I can decide how to interact with it.

### artifacts

- GET /

### detection_rule

GET request to /

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/agent_homepage.md` (this file) |
| impl | `src/surfaces/agent_homepage.ts` |
| test | `test/surfaces/metadata-only-surfaces.test.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
