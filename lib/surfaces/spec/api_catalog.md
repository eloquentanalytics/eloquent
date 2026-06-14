# surface:api_catalog

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `api_catalog` |
| category | emerging |
| user_types | coding_agent |

### description

RFC 9727 API catalog for automated API discovery via linkset format

### user_story

As an agent performing API discovery, I fetch /.well-known/api-catalog to find service-desc, service-doc, and status links in a machine-readable format, because RFC 9727 linksets are the standard way to advertise API metadata.

### artifacts

- GET /.well-known/api-catalog

### detection_rule

GET request to /.well-known/api-catalog

### standard_refs

- RFC 9727
- RFC 9264

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/api_catalog.md` (this file) |
| impl | `src/surfaces/api_catalog.ts` |
| test | `test/app.test.ts` (terminal-surfaces suite; no dedicated surface test yet) |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
