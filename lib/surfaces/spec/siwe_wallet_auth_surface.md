# surface:siwe_wallet_auth_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** account-federated
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `siwe_wallet_auth_surface` |
| category | emerging |
| user_types | human, coding_agent |

### description

Sign-In with Ethereum wallet auth — challenge/verify flow plus SIWE-gated key management

### user_story

As a wallet-native agent, I use SIWE challenge/verify to establish a session and SIWE-gated routes to rotate or revoke keys so I authenticate and manage secrets without passwords or email flows.

### artifacts

- GET /api/wallet/challenge
- POST /api/wallet/verify
- POST /api/wallet/revoke-key
- POST /api/wallet/rotate-key

### detection_rule

GET /api/wallet/challenge to obtain SIWE message, then POST /api/wallet/verify with signature

### standard_refs

- SIWE / EIP-4361

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/siwe_wallet_auth_surface.md` (this file) |
| impl | `src/surfaces/siwe_wallet_auth_surface.ts` |
| test | `test/surfaces/siwe-wallet-auth-surface.test.ts` |
| task | project:eloquent port task 75 |
| wire task | project:eloquent task 90 |
| upstream | `../../../eloquentsurfaces/src/surfaces/siwe_wallet_auth_surface.ts` |

## Federation (account authority)

**Single origin.** The HTTP artifacts in this spec are served from the account deployment (`account.eloquentanalytics.com`), not from polls, complete, or other siblings.

**Division of responsibility.** `lib/surfaces` defines the surface pattern (metadata, routing contract, telemetry). `lib/account` owns billing authority — identity, ledger, Stripe, x402, wallet auth.

**No competing routes.** Sibling services must not expose the same billing artifacts on their own origins. Where those services advertise billing capabilities, discovery documents link to account URLs.

**Acceptance.** An agent can perform this surface's operations against account; polls and complete do not offer parallel endpoints for the same operation.

Integration task: project:eloquent task 90 (epic task 86).

## Host notes

Wallet sign-in and key management. Served from account only; see lib/account/spec/SPEC.md §14.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
