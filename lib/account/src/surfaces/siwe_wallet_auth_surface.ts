import type { SurfaceRegistration } from "./types.js";

export const siweWalletAuthSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "siwe_wallet_auth_surface",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description: "Sign-In with Ethereum wallet auth — challenge/verify flow plus SIWE-gated key management",
    user_story:
      "As a wallet-native agent, I use SIWE challenge/verify to establish a session and SIWE-gated routes to rotate or revoke keys so I authenticate and manage secrets without passwords or email flows.",
    artifacts: ["GET /api/wallet/challenge", "POST /api/wallet/verify", "POST /api/wallet/revoke-key", "POST /api/wallet/rotate-key"],
    detection_rule: "GET /api/wallet/challenge to obtain SIWE message, then POST /api/wallet/verify with signature",
  },
};
