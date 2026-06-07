# surface:machine_readable_recovery_guidance

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `machine_readable_recovery_guidance` |
| category | emerging |
| user_types | coding_agent |

### description

RFC 9457 Problem Details error responses with recovery actions for machine clients

### user_story

As an autonomous agent handling 401/402/429/500, I read Problem Details and the errors catalog so I know the next concrete action—re-auth, add funds, backoff, or open docs—because unstructured error strings are hard to automate safely.

### artifacts

- GET /api/errors/catalog

### detection_rule

Request with Accept: application/problem+json or X-Machine-Client: true header

### standard_refs

- RFC 9457

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/machine_readable_recovery_guidance.md` (this file) |
| impl | `src/surfaces/machine_readable_recovery_guidance.ts` |
| test | `test/surfaces/machine-readable-recovery-guidance.test.ts` |
| task | project:eloquent port task 52 |
| upstream | `../../../eloquentsurfaces/src/surfaces/machine_readable_recovery_guidance.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
