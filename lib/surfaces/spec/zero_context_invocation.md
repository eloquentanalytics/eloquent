# surface:zero_context_invocation

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** declaration-only (no mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `zero_context_invocation` |
| category | speculative |
| user_types | coding_agent |

### description

Minimal-input invocation endpoint accepting shorthand formats for zero-context tool invocation without auth or session

### user_story

As a low-context agent, I POST /api/invoke with just a tool name and arguments — no auth, no prior session — and get back a structured result with an invocation_id and result_url in a single round-trip.

### artifacts

- POST /api/invoke

### detection_rule

POST request to /api/invoke with shorthand body (tool + args, or bare question+options) and no Authorization header or session cookie

## Routing contract

- **shape:** declaration-only (no mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/zero_context_invocation.md` (this file) |
| impl | `src/surfaces/zero_context_invocation.ts` |
| test | `test/surfaces/zero-context-invocation.test.ts` |
| task | project:eloquent port task 68 |
| upstream | `../../../eloquentsurfaces/src/surfaces/zero_context_invocation.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
