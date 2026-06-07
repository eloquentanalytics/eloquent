# surface:human_homepage

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** declaration-only (no mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `human_homepage` |
| category | standard |
| user_types | human |

### description

Human-readable homepage with styled layout, discovery links, and surface overview

### user_story

As a human visitor, I navigate to /?view=human to see a styled overview of the service — what it does, what discovery endpoints exist, and what surfaces are registered — without needing to parse machine-formatted data.

### artifacts

- GET /?view=human

### detection_rule

GET request to / with query parameter view=human

## Routing contract

- **shape:** declaration-only (no mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/human_homepage.md` (this file) |
| impl | `src/surfaces/human_homepage.ts` |
| test | `test/surfaces/metadata-only-surfaces.test.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
