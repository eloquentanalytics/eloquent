# surface:sdk_generated_examples_and_quickstarts

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `sdk_generated_examples_and_quickstarts` |
| category | emerging |
| user_types | human, coding_agent |

### description

Templated code examples for curl, TypeScript, Python, and MCP config

### user_story

As a bootstrap agent or developer assistant, I fetch /api/examples/:language for ready-to-run snippets so I wire auth, headers, and endpoints correctly on the first attempt, because copy-paste beats guessing from scattered docs.

### artifacts

- GET /api/examples
- GET /api/examples/:language

### detection_rule

GET request to /api/examples or /api/examples/:language

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/sdk_generated_examples_and_quickstarts.md` (this file) |
| impl | `src/surfaces/sdk_generated_examples_and_quickstarts.ts` |
| test | `test/surfaces/sdk-generated-examples.test.ts` |
| task | project:eloquent port task 58 |
| upstream | `../../../eloquentsurfaces/src/surfaces/sdk_generated_examples_and_quickstarts.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
