# surface:a2a_agent_card

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `a2a_agent_card` |
| category | emerging |
| user_types | coding_agent |

### description

A2A agent card at /.well-known/agent.json (and agent-card.json alias)

### user_story

As an A2A client, I fetch /.well-known/agent.json to discover the agent's skills, auth, and I/O modes, because the A2A protocol standardizes agent discovery.

### artifacts

- GET /.well-known/agent.json
- GET /.well-known/agent-card.json

### detection_rule

GET request to /.well-known/agent.json or /.well-known/agent-card.json

### standard_refs

- Google A2A Protocol

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/a2a_agent_card.md` (this file) |
| impl | `src/surfaces/a2a_agent_card.ts` |
| test | `test/surfaces/metadata-only-surfaces.test.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
