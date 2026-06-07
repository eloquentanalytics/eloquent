# surface:stripe_checkout_surface

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** account-federated
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `stripe_checkout_surface` |
| category | standard |
| user_types | human, coding_agent |

### description

Stripe Checkout credit purchase — authenticated users buy credits via card

### user_story

As an agent assisting a logged-in human, I POST /api/checkout to obtain a Stripe URL so they can add card-funded credits when balance is low, because fiat top-ups belong in hosted checkout, not in my autonomous loop.

### artifacts

- POST /api/checkout

### detection_rule

POST request to /api/checkout with amount_cents in JSON body

### standard_refs

- Stripe Checkout

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/stripe_checkout_surface.md` (this file) |
| impl | `src/surfaces/stripe_checkout_surface.ts` |
| test | `test/surfaces/stripe-checkout-surface.test.ts` |
| task | project:eloquent port task 73 |
| wire task | project:eloquent task 88 |
| upstream | `../../../eloquentsurfaces/src/surfaces/stripe_checkout_surface.ts` |

## Federation (account authority)

**Single origin.** The HTTP artifacts in this spec are served from the account deployment (`account.eloquentanalytics.com`), not from polls, complete, or other siblings.

**Division of responsibility.** `lib/surfaces` defines the surface pattern (metadata, routing contract, telemetry). `lib/account` owns billing authority — identity, ledger, Stripe, x402, wallet auth.

**No competing routes.** Sibling services must not expose the same billing artifacts on their own origins. Where those services advertise billing capabilities, discovery documents link to account URLs.

**Acceptance.** An agent can perform this surface's operations against account; polls and complete do not offer parallel endpoints for the same operation.

Integration task: project:eloquent task 88 (epic task 86).

## Host notes

Card-funded credit purchase. Served from account only; account owns the Stripe relationship.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
