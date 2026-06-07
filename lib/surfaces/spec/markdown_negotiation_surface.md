# surface:markdown_negotiation_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `markdown_negotiation_surface` |
| category | speculative |
| user_types | coding_agent |

### description

Content negotiation for Accept: text/markdown returning markdown versions of HTML pages

### user_story

As an agent fetching pages with Accept: text/markdown, I receive clean markdown instead of HTML so I can parse content more easily without DOM processing, because markdown is the native format for LLM consumption.

### artifacts

- Markdown response for Accept: text/markdown

### detection_rule

Request with Accept: text/markdown header receives text/markdown response

### standard_refs

- Cloudflare Markdown for Agents

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/markdown_negotiation_surface.md` (this file) |
| impl | `src/surfaces/markdown_negotiation_surface.ts` |
| test | `test/surfaces/markdown-negotiation-surface.test.ts` |
| task | project:eloquent port task 60 |
| upstream | `../../../eloquentsurfaces/src/surfaces/markdown_negotiation_surface.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
