# 0001 — Service-to-service account writes go through the HMAC internal gate

**Status:** accepted (owner-ratified 2026-06-11)

## Context

No service role may write another service's tables; bootstrap.sql grants
SELECT-only cross-schema. Account therefore exposes write endpoints for
siblings, gated by `X-Account-Internal-Auth` (HMAC of timestamp + body,
`lib/account/src/middleware/internal-gate.ts`, SPEC §5.4), with
`ACCOUNT_INTERNAL_SECRET` + IP allowlist already deployed via
docker-compose. As of this decision the gate has **zero callers**: no
service in the repo computes the header. Meanwhile five services
(agents, models, lookup, list, polls) carry dead `UPDATE
account.api_keys` statements that Postgres rejects and the code
silently swallows on every authenticated request, and complete uses a
third mechanism (bearer-key HTTP delegation) for key create/revoke
with `last_used_at` touch as a documented no-op.

## Decision

The HMAC internal gate is the single sanctioned mechanism for
service→account writes. The signer is implemented **once**, in the
shared surfaces auth module (`lib/surfaces`), as part of the account
client it exports. No service implements its own signer, bearer-key
write delegation, or direct cross-schema write.

## Consequences

- The surfaces auth module spec must define the signing contract
  (timestamp skew window, body hash, header format) to byte-match
  `internal-gate.ts`.
- account grows a `last_used_at` touch endpoint behind the gate;
  per-request touches are debounced client-side.
- The five dead `UPDATE account.api_keys` call sites are deleted
  during each service's adoption of the surfaces auth module — not as
  a separate sweep, to avoid touching the same files twice.
- complete's bearer-delegation paths migrate to the gate client during
  its adoption.
