# surface:agent_skills_index_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `agent_skills_index_surface` |
| category | emerging |
| user_types | coding_agent |

### description

Agent Skills Discovery index listing available skills with SHA256 digests

### user_story

As an agent performing skills discovery, I fetch /.well-known/agent-skills/index.json to enumerate all available skills with their names, descriptions, URLs, and content hashes, because the Agent Skills Discovery RFC standardizes how agents find and verify skills.

### artifacts

- GET /.well-known/agent-skills/index.json

### detection_rule

GET request to /.well-known/agent-skills/index.json

### standard_refs

- Agent Skills Discovery RFC v0.2.0

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/agent_skills_index_surface.md` (this file) |
| impl | `src/surfaces/agent_skills_index_surface.ts` |
| test | `test/surfaces/agent-skills-index-surface.test.ts` |
| task | project:eloquent port task 55 |
| upstream | `../../../eloquentsurfaces/src/surfaces/agent_skills_index_surface.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
