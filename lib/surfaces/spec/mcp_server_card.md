# surface:mcp_server_card

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `mcp_server_card` |
| category | emerging |
| user_types | coding_agent |

### description

MCP Server Card (SEP-1649) for Model Context Protocol server discovery

### user_story

As an MCP client performing server discovery, I fetch /.well-known/mcp/server-card.json to learn the server's capabilities, transport endpoint, and tools, because SEP-1649 standardizes MCP server metadata.

### artifacts

- GET /.well-known/mcp/server-card.json

### detection_rule

GET request to /.well-known/mcp/server-card.json

### standard_refs

- SEP-1649
- Model Context Protocol

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/mcp_server_card.md` (this file) |
| impl | `src/surfaces/mcp_server_card.ts` |
| test | `test/app.test.ts` (terminal-surfaces suite; no dedicated surface test yet) |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
