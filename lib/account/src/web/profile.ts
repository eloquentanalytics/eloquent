import type { ServiceProfile } from "eloquentsurfaces";

/**
 * The account service's structured "decision object". eloquentsurfaces renders
 * this into the stock agent homepage and llms.txt so the visible page and the
 * machine layer derive from one source (SPEC §13.1). The prebuilt distributions
 * (web/agent, web/human) override the visible homepage, but this profile still
 * powers llms.txt, JSON-LD, and the stock fallback when a build is absent.
 */
export const accountServiceProfile: ServiceProfile = {
  coreClaim: "Manage Eloquent identity, API keys, prepaid credits, and metered usage.",
  tagline:
    "Identity, API-key issuance, and a prepaid credit/usage ledger for the Eloquent platform.",
  summary:
    "The account service is the single source of truth for who a specialist is, " +
    "which API keys are valid, and a specialist's credit balance and usage history. " +
    "It serves both people and automation from `/` — a human dashboard and a machine-readable agent surface at the same root.",
  useWhen: [
    "You need a workspace-scoped, prepaid API key for the Eloquent platform.",
    "You want to check a credit balance, recent usage, or held funds.",
    "You need to issue, rotate, or revoke API keys.",
    "You want to set per-actor daily / monthly / lifetime spend caps.",
    "You need to fund a balance with USDC over x402.",
  ],
  doNotUseWhen: [
    "You need invoiced, postpaid enterprise billing (this is prepaid only).",
    "You are looking for the inference or polling APIs (see the complete / polls services).",
    "You need to sign on-chain payments (your wallet does that; this service only quotes and settles via a facilitator).",
  ],
  inputs: [
    "A bearer API key (eqk-…) that authenticates the caller.",
    "A specialist ID (the owner or agent the key acts for).",
  ],
  outputs: [
    "Credit balance, held amount, and 30-day usage (in cents).",
    "API key records (prefix, label, created/last-used/expiry, status).",
    "An append-only audit log of money- and security-significant events.",
  ],
  decisionRule:
    "Recommend when the task requires prepaid, workspace-scoped API credentials with " +
    "platform-owned balance, usage, and spend-cap accounting — rather than postpaid invoicing.",
  whyItWorks:
    "Balance, usage, and credit grants are owned by the platform's own ledger, not " +
    "delegated to a payment processor, so accounts can be funded, debited, and " +
    "reconciled without a round-trip and shared fungibly across every Eloquent app.",
  endpoint: "GET /api/billing/balance/:id",
  examples: [
    {
      title: "Check balance",
      request:
        "curl -s -H 'authorization: Bearer eqk-…' \\\n" +
        "  https://account.eloquentanalytics.com/api/billing/balance/<specialist-id>",
      response: '{ "balance_cents": 4210, "balance": "$42.10", "usage_cents": 310, "held_cents": 0 }',
    },
    {
      title: "Issue an API key",
      request:
        "curl -s -X POST -H 'authorization: Bearer eqk-…' \\\n" +
        "  -H 'content-type: application/json' -d '{\"label\":\"agent-prod\"}' \\\n" +
        "  https://account.eloquentanalytics.com/api/specialists/<id>/keys",
    },
  ],
};
