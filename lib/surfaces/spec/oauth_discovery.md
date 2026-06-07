# surface:oauth_discovery

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** shipped
- **tier:** builtin
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `oauth_discovery` |
| category | emerging |
| user_types | coding_agent |

### description

OAuth protected resource metadata (RFC 9728) and OIDC discovery (RFC 8414)

### user_story

As an agent attempting to authenticate, I fetch /.well-known/oauth-protected-resource and /.well-known/openid-configuration to discover the authorization server and endpoints, because these RFCs standardize OAuth discovery.

### artifacts

- GET /.well-known/oauth-protected-resource
- GET /.well-known/openid-configuration

### detection_rule

GET request to /.well-known/oauth-protected-resource or /.well-known/openid-configuration

### standard_refs

- RFC 8414
- RFC 9728
- OpenID Connect Discovery 1.0

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/oauth_discovery.md` (this file) |
| impl | `src/surfaces/oauth_discovery.ts` |
| test | `test/surfaces/oauth-discovery-surface.test.ts` |

## Host notes

Config/registry only — no service-specific backend wiring.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
