# surface:web_bot_auth_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** routing
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `web_bot_auth_surface` |
| category | speculative |
| user_types | coding_agent, browser_agent |

### description

Bot request signature verification framework for authenticated crawler access

### user_story

As a verified web crawler or AI bot, I sign my requests with cryptographic signatures so the server can verify my identity without relying on spoofable User-Agent headers, because request signing prevents bot impersonation and enables authenticated access control.

### artifacts

- Middleware: Bot signature verification
- Response header: X-Bot-Verified
- GET /api/bot-auth/verify

### detection_rule

Presence of X-Bot-Signature or similar authentication headers in requests

### standard_refs

- Web Bot Authentication (Experimental)

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** no

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/web_bot_auth_surface.md` (this file) |
| impl | `src/surfaces/web_bot_auth_surface.ts` |
| test | `test/surfaces/web-bot-auth-surface.test.ts` |
| task | project:eloquent port task 61 |
| upstream | `../../../eloquentsurfaces/src/surfaces/web_bot_auth_surface.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
