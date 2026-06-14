# surface:sitemap_xml

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `sitemap_xml` |
| category | standard |
| user_types | coding_agent, browser_agent |

### description

XML sitemap with canonical URLs for search engines and discovery agents

### user_story

As a web crawler or search indexer, I fetch /sitemap.xml to discover all public pages and API endpoints efficiently, because sitemaps are the standard way to enumerate a site's URL structure.

### artifacts

- GET /sitemap.xml

### detection_rule

GET request to /sitemap.xml

### standard_refs

- Sitemaps.org Protocol

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/sitemap_xml.md` (this file) |
| impl | `src/surfaces/sitemap_xml.ts` |
| test | `test/app.test.ts` (terminal-surfaces suite; no dedicated surface test yet) |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
