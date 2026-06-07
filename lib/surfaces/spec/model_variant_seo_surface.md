# surface:model_variant_seo_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** service-light
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `model_variant_seo_surface` |
| category | emerging |
| user_types | coding_agent, browser_agent |

### description

Machine-readable tool variant registry derived from registered tools with SEO-friendly HTML pages

### user_story

As an agent, I GET /api/models to enumerate all available tool variants with name, description, and capability metadata in a stable JSON envelope.

### artifacts

- GET /models
- GET /api/models

### detection_rule

GET request to /api/models or /models

### standard_refs

- SEO / HTML (WHATWG Living Standard)
- OpenAPI 3.x

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/model_variant_seo_surface.md` (this file) |
| impl | `src/surfaces/model_variant_seo_surface.ts` |
| test | `test/surfaces/model-variant-seo-surface.test.ts` |
| task | project:eloquent port task 71 |
| upstream | `../../../eloquentsurfaces/src/surfaces/model_variant_seo_surface.ts` |

## Host notes

SEO pages from collectTools(); complete/polls need cost/capability fields on ToolDescriptor.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
