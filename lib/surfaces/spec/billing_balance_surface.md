# surface:billing_balance_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** account-federated
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `billing_balance_surface` |
| category | standard |
| user_types | coding_agent, human |

### description

Balance and usage queries — check credit balance and usage before invoking polls

### user_story

As a thrifty agent, I GET /api/balance before expensive polls so I can branch to funding flows or smaller presets instead of failing mid-task with 402.

### artifacts

- GET /api/balance

### detection_rule

GET request to /api/balance with session cookie or API key

### standard_refs

- RFC 7235

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/billing_balance_surface.md` (this file) |
| impl | `src/surfaces/billing_balance_surface.ts` |
| test | `test/surfaces/billing-balance-surface.test.ts` |
| task | project:eloquent port task 72 |
| wire task | project:eloquent task 87 |
| upstream | `../../../eloquentsurfaces/src/surfaces/billing_balance_surface.ts` |

## Federation (account authority)

**Single origin.** The HTTP artifacts in this spec are served from the account deployment (`account.eloquentanalytics.com`), not from polls, complete, or other siblings.

**Division of responsibility.** `lib/surfaces` defines the surface pattern (metadata, routing contract, telemetry). `lib/account` owns billing authority — identity, ledger, Stripe, x402, wallet auth.

**No competing routes.** Sibling services must not expose the same billing artifacts on their own origins. Where those services advertise billing capabilities, discovery documents link to account URLs.

**Acceptance.** An agent can perform this surface's operations against account; polls and complete do not offer parallel endpoints for the same operation.

Integration task: project:eloquent task 87 (epic task 86).

## Host notes

Balance and usage query. Served from account only; account holds billing authority.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
