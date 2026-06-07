# surface:free_unauthenticated_invocation

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** declaration-only (no mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `free_unauthenticated_invocation` |
| category | speculative |
| user_types | coding_agent |

### description

Anonymous agents invoke free-tier tools without authentication using open-weight models with tighter input limits

### user_story

As an unauthenticated agent, I POST /api/invoke without credentials and get a free-tier tool result using open-weight models, tighter validation limits (question: 1000 chars, options: 50 chars, max 5 options), and zero cost, so I can evaluate the service before creating an account.

### artifacts

- POST /api/invoke (unauthenticated)

### detection_rule

POST /api/invoke without Authorization header

## Routing contract

- **shape:** declaration-only (no mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/free_unauthenticated_invocation.md` (this file) |
| impl | `src/surfaces/free_unauthenticated_invocation.ts` |
| test | `test/surfaces/free-unauthenticated-quick-poll.test.ts` |
| task | project:eloquent port task 67 |
| upstream | `../../../eloquentsurfaces/src/surfaces/free_unauthenticated_invocation.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
