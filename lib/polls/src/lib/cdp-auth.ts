import { SignJWT, importPKCS8 } from "jose";
import crypto from "crypto";
import { config } from "../config.js";

/**
 * Decode CDP_API_KEY_SECRET (base64-encoded Ed25519 seed) into a CryptoKey
 * suitable for jose's SignJWT.
 */
async function getSigningKey(): Promise<CryptoKey> {
  const secretB64 = config.CDP_API_KEY_SECRET;
  if (!secretB64) {
    throw new Error("CDP_API_KEY_SECRET is not configured");
  }

  // CDP provides a 64-byte base64 blob: 32-byte seed ‖ 32-byte public key.
  // Node crypto needs the seed in PKCS#8 DER wrapper for Ed25519.
  const raw = Buffer.from(secretB64, "base64");
  const seed = raw.subarray(0, 32);

  // PKCS#8 DER prefix for Ed25519 private key (RFC 8410)
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const pkcs8Der = Buffer.concat([pkcs8Prefix, seed]);

  // Convert to PEM for jose's importPKCS8
  const pem =
    "-----BEGIN PRIVATE KEY-----\n" +
    pkcs8Der.toString("base64") +
    "\n-----END PRIVATE KEY-----";

  return importPKCS8(pem, "EdDSA");
}

let _signingKey: CryptoKey | null = null;

async function signingKey(): Promise<CryptoKey> {
  if (!_signingKey) {
    _signingKey = await getSigningKey();
  }
  return _signingKey;
}

/**
 * Create a CDP-compatible JWT for authenticating requests to the CDP facilitator.
 *
 * @param method HTTP method (e.g. "POST")
 * @param uri    Request URI without scheme (e.g. "api.cdp.coinbase.com/platform/v2/x402/settle")
 */
export async function createCdpJwt(method: string, uri: string): Promise<string> {
  const keyId = config.CDP_API_KEY_ID;
  if (!keyId) {
    throw new Error("CDP_API_KEY_ID is not configured");
  }

  const now = Math.floor(Date.now() / 1000);
  const key = await signingKey();

  return new SignJWT({
    sub: keyId,
    iss: "cdp",
    aud: ["cdp_service"],
    nbf: now,
    exp: now + 120,
    uri: `${method} ${uri}`,
  })
    .setProtectedHeader({
      alg: "EdDSA",
      typ: "JWT",
      kid: keyId,
      nonce: crypto.randomUUID(),
    })
    .sign(key);
}
