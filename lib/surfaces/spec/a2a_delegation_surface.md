# surface:a2a_delegation_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `a2a_delegation_surface` |
| category | standard |
| user_types | coding_agent |

### description

Google A2A task endpoint for agent-to-agent delegation (agent card discovery is owned by a2a_agent_card)

### user_story

As a delegating agent on Google A2A, I POST tasks to the standard endpoint so I hand off work using the same protocol as other agents, because my orchestrator expects A2A-shaped execution. Agent card discovery is handled by the a2a_agent_card builtin surface at /.well-known/agent.json.

### artifacts

- POST /api/a2a/tasks/send

### detection_rule

POST to /api/a2a/tasks/send

### ownership note

`/.well-known/agent.json` is owned exclusively by the `a2a_agent_card` builtin surface.
The delegation surface does NOT mount that path — it serves only the task endpoint.

### standard_refs

- Google A2A Protocol

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/a2a_delegation_surface.md` (this file) |
| impl | `src/surfaces/a2a_delegation_surface.ts` |
| test | `test/surfaces/a2a-delegation-surface.test.ts` |
| task | project:eloquent port task 63 |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
