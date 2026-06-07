# surface:llms_txt

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `llms_txt` |
| category | emerging |
| user_types | coding_agent, browser_agent |

### description

LLM-optimized documentation at /llms.txt generated from the surface registry

### user_story

As an LLM agent doing web-style discovery, I fetch /llms.txt to ingest a curated, model-tuned doc slice, because it is faster and cleaner than scraping marketing pages.

### artifacts

- GET /llms.txt

### detection_rule

GET request to /llms.txt

### standard_refs

- llms.txt

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/llms_txt.md` (this file) |
| impl | `src/surfaces/llms_txt.ts` |
| test | `test/surfaces/metadata-only-surfaces.test.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
