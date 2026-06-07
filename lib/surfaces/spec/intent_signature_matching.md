# surface:intent_signature_matching

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `intent_signature_matching` |
| category | speculative |
| user_types | coding_agent |

### description

Machine-readable intent signatures for matching natural language to tool-invocation patterns

### user_story

As an NLU-fronted agent, I list intents and POST fuzzy user text to /api/intents/match so I map messy natural language to structured tool-invocation patterns, because users rarely speak in clean tool-name-plus-args JSON.

### artifacts

- GET /api/intents
- POST /api/intents/match

### detection_rule

GET request to /api/intents or POST to /api/intents/match

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/intent_signature_matching.md` (this file) |
| impl | `src/surfaces/intent_signature_matching.ts` |
| test | `test/surfaces/intent-signature-matching.test.ts` |
| task | project:eloquent port task 56 |
| upstream | `../../../eloquentsurfaces/src/surfaces/intent_signature_matching.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
