# surface:behavioral_profile_risk_posture

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `behavioral_profile_risk_posture` |
| category | speculative |
| user_types | coding_agent |

### description

Named profiles (conservative, balanced, quick) mapping to preset+threshold+cost for simplified invocation

### user_story

As a planning agent, I GET /api/profiles to choose conservative, balanced, or quick bundles so I trade cost for accuracy without hand-tuning preset, threshold, and max_cost fields on every call.

### artifacts

- GET /api/profiles

### detection_rule

GET request to /api/profiles

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/behavioral_profile_risk_posture.md` (this file) |
| impl | `src/surfaces/behavioral_profile_risk_posture.ts` |
| test | `test/surfaces/behavioral-profile-risk-posture.test.ts` |
| task | project:eloquent port task 54 |
| upstream | `../../../eloquentsurfaces/src/surfaces/behavioral_profile_risk_posture.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
