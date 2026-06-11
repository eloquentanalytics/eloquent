/**
 * Fake Auth0 fetchImpl for OIDC tests.
 *
 * Handles:
 *   POST /oauth/token  — returns a JSON body with a signed id_token
 *   GET  /.well-known/jwks.json — returns the matching public JWK set
 *
 * Generate a keypair per test file:
 *   const { fakeFetch, issuer } = await createFakeAuth0({ domain: "test.auth0.com" });
 *   // pass fakeFetch as fetchImpl to createOidcAuth
 */

import * as jose from "jose";

export interface FakeAuth0Options {
  domain: string;
  clientId?: string;
  /** Additional claims to inject into the id_token payload. */
  extraClaims?: Record<string, unknown>;
  /** Make token exchange return an error body instead. */
  tokenError?: string;
}

export interface FakeAuth0 {
  /** fetchImpl to inject into createOidcAuth. */
  fetchImpl: typeof fetch;
  /** Issuer URL (https://<domain>/). */
  issuer: string;
  /** The generated public key as JWK (for external JWKS assertions). */
  publicJwk: jose.JWK;
  /** Sign an id_token with any claims — useful for forging test tokens. */
  signToken(claims: Record<string, unknown>): Promise<string>;
  /** Replace extra claims on the NEXT token exchange. */
  setExtraClaims(claims: Record<string, unknown>): void;
}

export async function createFakeAuth0(opts: FakeAuth0Options): Promise<FakeAuth0> {
  const { domain, clientId = "test-client-id" } = opts;
  const issuer = `https://${domain}/`;

  // Generate an RS256 keypair
  const { privateKey, publicKey } = await jose.generateKeyPair("RS256");
  const publicJwk = await jose.exportJWK(publicKey);
  // Add required JWK fields for JWKS endpoint
  const jwk: jose.JWK = { ...publicJwk, kty: "RSA", use: "sig", alg: "RS256", kid: "test-key-1" };

  let extraClaims: Record<string, unknown> = opts.extraClaims ?? {};

  async function signToken(claims: Record<string, unknown>): Promise<string> {
    const payload: jose.JWTPayload = {
      iss: issuer,
      aud: clientId,
      sub: claims["sub"] as string ?? "auth0|test-user-123",
      email: claims["email"] ?? "test@example.com",
      name: claims["name"] ?? "Test User",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...claims,
    };
    return await new jose.SignJWT(payload)
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .sign(privateKey);
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const method = (init?.method ?? (typeof input !== "string" && !(input instanceof URL) ? (input as Request).method : "GET")).toUpperCase();

    // POST /oauth/token
    if (method === "POST" && url.endsWith("/oauth/token")) {
      if (opts.tokenError) {
        return new Response(
          JSON.stringify({ error: opts.tokenError, error_description: "Fake error" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      const idToken = await signToken(extraClaims);
      return new Response(
        JSON.stringify({
          access_token: "fake-access-token",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    // GET /.well-known/jwks.json
    if (method === "GET" && url.includes("/.well-known/jwks.json")) {
      return new Response(
        JSON.stringify({ keys: [jwk] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response("Not found", { status: 404 });
  };

  return {
    fetchImpl,
    issuer,
    publicJwk: jwk,
    signToken,
    setExtraClaims(claims) {
      extraClaims = claims;
    },
  };
}
