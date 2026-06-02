import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("oauth_discovery_surface", () => {
  describe("GET /.well-known/openid-configuration", () => {
    it("returns 200 with OIDC configuration", async () => {
      const res = await app.request("/.well-known/openid-configuration");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("issuer");
      expect(body).toHaveProperty("authorization_endpoint");
      expect(body).toHaveProperty("token_endpoint");
      expect(body).toHaveProperty("jwks_uri");
    });

    it("includes supported scopes and response types", async () => {
      const res = await app.request("/.well-known/openid-configuration");
      const body = await res.json();
      expect(Array.isArray(body.scopes_supported)).toBe(true);
      expect(body.scopes_supported).toContain("openid");
      expect(Array.isArray(body.response_types_supported)).toBe(true);
    });

    it("includes supported algorithms and methods", async () => {
      const res = await app.request("/.well-known/openid-configuration");
      const body = await res.json();
      expect(Array.isArray(body.id_token_signing_alg_values_supported)).toBe(true);
      expect(body.id_token_signing_alg_values_supported).toContain("RS256");
    });
  });

  describe("GET /.well-known/oauth-protected-resource", () => {
    it("returns 200 with protected resource metadata", async () => {
      const res = await app.request("/.well-known/oauth-protected-resource");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("resource");
      expect(body).toHaveProperty("authorization_servers");
    });

    it("declares authorization servers", async () => {
      const res = await app.request("/.well-known/oauth-protected-resource");
      const body = await res.json();
      expect(Array.isArray(body.authorization_servers)).toBe(true);
      expect(body.authorization_servers.length).toBeGreaterThan(0);
    });

    it("includes supported scopes and bearer methods", async () => {
      const res = await app.request("/.well-known/oauth-protected-resource");
      const body = await res.json();
      expect(Array.isArray(body.scopes_supported)).toBe(true);
      expect(Array.isArray(body.bearer_methods_supported)).toBe(true);
      expect(body.bearer_methods_supported).toContain("header");
    });

    it("includes resource documentation link", async () => {
      const res = await app.request("/.well-known/oauth-protected-resource");
      const body = await res.json();
      expect(body.resource_documentation).toBeDefined();
      expect(body.resource_documentation).toContain("/api/docs");
    });
  });
});
