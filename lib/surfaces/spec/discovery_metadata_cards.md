# surface:discovery_metadata_cards

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `discovery_metadata_cards` |
| category | emerging |
| user_types | coding_agent, browser_agent |

### description

Multi-format agent cards at /.well-known/ai-plugin.json and /api/agent-card for agent discovery

### user_story

As a discovery agent, I pull the plugin manifest and unified agent card so I register this service in hosts that crawl .well-known or expect a single capability summary, because those entry points are optimized for automated onboarding.

### artifacts

- GET /.well-known/ai-plugin.json
- GET /api/agent-card

### detection_rule

GET request to /.well-known/ai-plugin.json or /api/agent-card

### standard_refs

- OpenAI Plugin Manifest

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/discovery_metadata_cards.md` (this file) |
| impl | `src/surfaces/discovery_metadata_cards.ts` |
| test | `test/surfaces/discovery-metadata-cards.test.ts` |
| task | project:eloquent port task 50 |
| upstream | `../../../eloquentsurfaces/src/surfaces/discovery_metadata_cards.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
