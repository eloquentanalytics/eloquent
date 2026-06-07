# surface:streaming_status_partial_progress

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** service-bound
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `streaming_status_partial_progress` |
| category | emerging |
| user_types | coding_agent, browser_agent |

### description

SSE endpoint for real-time partial progress events during long-running tool invocation

### user_story

As an interactive agent, I open the SSE stream on POST /api/invoke/stream so I can surface partial progress to a user or supervisor while the tool runs, because blocking until completion feels unresponsive for long invocations.

### artifacts

- POST /api/invoke/stream

### detection_rule

POST request to /api/invoke/stream with Accept: text/event-stream

### standard_refs

- W3C Server-Sent Events
- RFC 9112

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/streaming_status_partial_progress.md` (this file) |
| impl | `src/surfaces/streaming_status_partial_progress.ts` |
| test | `test/surfaces/streaming-status-partial-progress.test.ts` |
| task | project:eloquent port task 76 |
| upstream | `../../../eloquentsurfaces/src/surfaces/streaming_status_partial_progress.ts` |

## Host notes

SSE stub; real progress needs complete async queue bridge.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
