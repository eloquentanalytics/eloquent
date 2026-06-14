# surface:link_headers

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `link_headers` |
| category | emerging |
| user_types | coding_agent, browser_agent |

### description

RFC 8288 Link headers on the homepage for agent resource discovery

### user_story

As an agent fetching the homepage, I parse Link headers to discover the API catalog, agent card, and llms.txt without parsing HTML, because RFC 8288 Link headers provide machine-readable navigation.

### artifacts

- Link header on GET /

### detection_rule

Link header present in response to GET /

### standard_refs

- RFC 8288
- RFC 9727

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/link_headers.md` (this file) |
| impl | `src/surfaces/link_headers.ts` |
| test | `test/app.test.ts` (link_headers telemetry suite; no dedicated surface test yet) |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
