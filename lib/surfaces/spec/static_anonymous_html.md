# surface:static_anonymous_html

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** declaration-only (no mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `static_anonymous_html` |
| category | emerging |
| user_types | human, coding_agent |

### description

Server-rendered anonymous HTML pages with baked-in data and HTTP caching headers (Cache-Control, Vary, ETag)

### user_story

As an anonymous visitor or crawling agent, I GET / or any public HTML page and receive fully-rendered markup with real data baked in — no client-side fetch needed — and the response carries Cache-Control / ETag headers so CDNs and HTTP clients cache it efficiently.

### artifacts

- GET / (static)
- GET /surfaces (static)
- GET /pricing (static)
- GET /result/:id (static)

### detection_rule

Anonymous GET to any public HTML route where the response carries Cache-Control: public and an ETag header

### standard_refs

- RFC 7234
- RFC 7232
- RFC 7231

## Routing contract

- **shape:** declaration-only (no mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/static_anonymous_html.md` (this file) |
| impl | `src/surfaces/static_anonymous_html.ts` |
| test | `test/surfaces/static-anonymous-html.test.ts` |
| task | project:eloquent port task 65 |
| upstream | `../../../eloquentsurfaces/src/surfaces/static_anonymous_html.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
