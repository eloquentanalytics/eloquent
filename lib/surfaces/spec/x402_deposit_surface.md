# surface:x402_deposit_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** account-federated
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `x402_deposit_surface` |
| category | emerging |
| user_types | coding_agent |

### description

x402 USDC deposit — agents pay on-chain via HTTP 402 protocol to fund accounts

### user_story

As an on-chain agent, I drive the POST /api/deposit 402 handshake with X-Payment so I fund USDC programmatically without Stripe, because my treasury and policy are wallet-native.

### artifacts

- POST /api/deposit

### detection_rule

POST request to /api/deposit with amount_usd; 402 response triggers X-Payment flow

### standard_refs

- x402

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/x402_deposit_surface.md` (this file) |
| impl | `src/surfaces/x402_deposit_surface.ts` |
| test | `test/surfaces/x402-deposit-surface.test.ts` |
| task | project:eloquent port task 74 |
| wire task | project:eloquent task 89 |
| upstream | `../../../eloquentsurfaces/src/surfaces/x402_deposit_surface.ts` |

## Federation (account authority)

**Single origin.** The HTTP artifacts in this spec are served from the account deployment (`account.eloquentanalytics.com`), not from polls, complete, or other siblings.

**Division of responsibility.** `lib/surfaces` defines the surface pattern (metadata, routing contract, telemetry). `lib/account` owns billing authority — identity, ledger, Stripe, x402, wallet auth.

**No competing routes.** Sibling services must not expose the same billing artifacts on their own origins. Where those services advertise billing capabilities, discovery documents link to account URLs.

**Acceptance.** An agent can perform this surface's operations against account; polls and complete do not offer parallel endpoints for the same operation.

Integration task: project:eloquent task 89 (epic task 86).

## Host notes

On-chain USDC deposit. Served from account only; see lib/account/spec/SPEC.md §6.6.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
