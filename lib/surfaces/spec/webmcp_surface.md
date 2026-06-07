# surface:webmcp_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `webmcp_surface` |
| category | speculative |
| user_types | browser_agent |

### description

WebMCP browser API exposing tools via navigator.modelContext for in-browser AI agents

### user_story

As an AI agent running in a browser (e.g., Chrome's built-in AI), I access navigator.modelContext to discover and invoke site tools directly without API keys or authentication flows, because WebMCP standardizes browser-native tool exposure.

### artifacts

- JavaScript: navigator.modelContext.registerTool()

### detection_rule

Browser detects WebMCP tools via navigator.modelContext API

### standard_refs

- WebMCP Specification (W3C Web Machine Learning CG)

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/webmcp_surface.md` (this file) |
| impl | `src/surfaces/webmcp_surface.ts` |
| test | `test/surfaces/webmcp-surface.test.ts` |
| task | project:eloquent port task 62 |
| upstream | `../../../eloquentsurfaces/src/surfaces/webmcp_surface.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
