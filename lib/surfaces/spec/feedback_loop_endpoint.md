# surface:feedback_loop_endpoint

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** service-light
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `feedback_loop_endpoint` |
| category | speculative |
| user_types | coding_agent, human |

### description

Submit and retrieve feedback on tool invocation outcomes for quality improvement

### user_story

As a learning agent, I POST feedback on an invocation outcome and sometimes read it back so humans or pipelines can track quality and calibrate trust, because silent failures make multi-model consensus hard to govern.

### artifacts

- POST /api/feedback
- GET /api/feedback/:id

### detection_rule

POST to /api/feedback or GET /api/feedback/:id

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/feedback_loop_endpoint.md` (this file) |
| impl | `src/surfaces/feedback_loop_endpoint.ts` |
| test | `test/surfaces/feedback-loop-endpoint.test.ts` |
| task | project:eloquent port task 69 |
| upstream | `../../../eloquentsurfaces/src/surfaces/feedback_loop_endpoint.ts` |

## Host notes

Library ships in-memory store; polls host should persist via backend handler.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
