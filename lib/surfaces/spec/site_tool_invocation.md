# surface:site_tool_invocation

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `site_tool_invocation` |
| category | standard |
| user_types | coding_agent |

### description

HTTP endpoints for querying the surface catalog programmatically

### user_story

As an agent, I POST to /api/tools/list_surfaces or /api/tools/get_surface to query the catalog, because these traced tool endpoints let me discover and inspect every surface the site exposes.

### artifacts

- POST /api/tools/list_surfaces
- POST /api/tools/get_surface

### detection_rule

POST request to /api/tools/list_surfaces or /api/tools/get_surface

## Routing contract

- **shape:** active (mount)
- **tools:** list_surfaces, get_surface
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/site_tool_invocation.md` (this file) |
| impl | `site/surfaces/site_tool_invocation.ts` |
| test | `—` |

## Host notes

Site-only surface; wires list_surfaces and get_surface backend tools. See spec/website.md.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
