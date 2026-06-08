import { config } from "../config.js";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { PaymentRequirements, PaymentPayload } from "@x402/core/types";
import { createCdpJwt } from "./cdp-auth.js";
import { log } from "./logger.js";

// USDC contract addresses by network (CAIP-2 format)
const USDC_ADDRESSES: Record<string, string> = {
  "eip155:8453": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Base
  "eip155:84532": "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  "eip155:1": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", // Ethereum
};

function getNetwork(): string {
  const networkName = config.X402_NETWORK || "base";
  const networkMap: Record<string, string> = {
    base: "eip155:8453",
    "base-sepolia": "eip155:84532",
    ethereum: "eip155:1",
  };
  return networkMap[networkName] || `eip155:${networkName}`;
}

/**
 * Create x402 PaymentRequirements for a deposit of the given USD amount.
 */
export function createPaymentRequirements(amountUsd: number, depositId: string): PaymentRequirements {
  const network = getNetwork();
  const usdcAddress = USDC_ADDRESSES[network];
  if (!usdcAddress) {
    throw new Error(`Unsupported network for x402: ${network}`);
  }

  // USDC has 6 decimals, so $1.00 = 1_000_000
  const amountSmallestUnit = String(Math.round(amountUsd * 1_000_000));

  return {
    scheme: "exact",
    network: network as `${string}:${string}`,
    asset: usdcAddress,
    amount: amountSmallestUnit,
    payTo: config.X402_PAY_TO_ADDRESS,
    maxTimeoutSeconds: 300,
    extra: {
      depositId,
      description: `Eloquent Poll deposit: $${amountUsd.toFixed(2)}`,
    },
  };
}

/**
 * Decode the X-Payment header into a PaymentPayload.
 */
export function decodePaymentHeader(xPaymentHeader: string): PaymentPayload | null {
  try {
    return decodePaymentSignatureHeader(xPaymentHeader) as PaymentPayload;
  } catch {
    return null;
  }
}

/**
 * Lazy singleton facilitator client. Uses CDP JWT auth headers when
 * CDP_API_KEY_ID / CDP_API_KEY_SECRET are configured (production),
 * falls back to no auth headers (testnet x402.org facilitator).
 */
let _facilitator: HTTPFacilitatorClient | null = null;

function getFacilitator(): HTTPFacilitatorClient {
  if (!_facilitator) {
    const url = config.X402_FACILITATOR_URL;
    if (!url) {
      throw new Error("X402_FACILITATOR_URL not configured");
    }

    _facilitator = new HTTPFacilitatorClient({
      url,
      createAuthHeaders: async () => {
        const makeHeaders = async (path: string): Promise<Record<string, string>> => {
          if (!config.CDP_API_KEY_ID || !config.CDP_API_KEY_SECRET) return {};
          const jwt = await createCdpJwt("POST", `api.cdp.coinbase.com/platform/v2/x402/${path}`);
          return { Authorization: `Bearer ${jwt}` };
        };
        return {
          verify: await makeHeaders("verify"),
          settle: await makeHeaders("settle"),
          supported: await makeHeaders("supported"),
        };
      },
    });
  }
  return _facilitator;
}

/**
 * Settle a payment via the facilitator.
 * Returns payer address and transaction hash on success, null on failure.
 */
export async function verifyPayment(
  paymentPayload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<{ payer: string; txHash: string } | null> {
  const facilitator = getFacilitator();

  try {
    const result = await facilitator.settle(paymentPayload, requirements);

    if (!result.success || !result.payer || !result.transaction) {
      return null;
    }

    return {
      payer: result.payer,
      txHash: result.transaction,
    };
  } catch (err) {
    log.error({ err }, "x402_facilitator_settle_failed");
    return null;
  }
}
