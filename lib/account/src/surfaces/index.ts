import type { SurfaceRegistration } from "./types.js";
import { siweWalletAuthSurface } from "./siwe_wallet_auth_surface.js";
import { x402DepositSurface } from "./x402_deposit_surface.js";
import { billingBalanceSurface } from "./billing_balance_surface.js";
import { freeTrialCreditsSurface } from "./free_trial_credits_surface.js";
import { prepaidApiKeySurface } from "./prepaid_api_key_surface.js";
import { oauthDiscoverySurface } from "./oauth_discovery_surface.js";

export const accountSurfaces: SurfaceRegistration[] = [
  siweWalletAuthSurface,
  x402DepositSurface,
  billingBalanceSurface,
  freeTrialCreditsSurface,
  prepaidApiKeySurface,
  oauthDiscoverySurface,
];
