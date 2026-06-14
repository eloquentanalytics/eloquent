# surface:robots_txt

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `robots_txt` |
| category | standard |
| user_types | coding_agent, browser_agent |

### description

robots.txt with AI bot directives and Content Signals for crawl control

### user_story

As a discovery crawler or AI training agent, I fetch /robots.txt to learn which paths I may access and whether content can be used for training, search, or agent input, because this is the universal entry point for automated access policies.

### artifacts

- GET /robots.txt

### detection_rule

GET request to /robots.txt

### standard_refs

- RFC 9309
- Content Signals v1

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/robots_txt.md` (this file) |
| impl | `src/surfaces/robots_txt.ts` |
| test | `test/app.test.ts` (terminal-surfaces suite; no dedicated surface test yet) |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
