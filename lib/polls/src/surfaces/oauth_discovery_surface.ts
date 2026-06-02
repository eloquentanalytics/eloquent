import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "oauth_discovery_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "OAuth/OIDC discovery metadata (RFC 8414) and protected resource metadata (RFC 9728)",
    user_story:
      "As an agent attempting to authenticate with this API, I fetch /.well-known/openid-configuration and /.well-known/oauth-protected-resource to discover authorization endpoints, token endpoints, and which authorization servers can issue tokens for this resource, because these RFCs standardize OAuth discovery.",
    artifacts: [
      "GET /.well-known/openid-configuration",
      "GET /.well-known/oauth-protected-resource",
    ],
    detection_rule: "GET request to /.well-known/openid-configuration or /.well-known/oauth-protected-resource",
    standard_refs: ["RFC 8414", "RFC 9728", "OpenID Connect Discovery 1.0"],
  },
  openapi: {
    "/.well-known/openid-configuration": {
      get: {
        operationId: "getOidcConfiguration",
        summary: "OpenID Connect discovery metadata",
        description: "OpenID Connect discovery metadata pointing to Auth0 authorization server. Provides issuer, authorization_endpoint, token_endpoint, jwks_uri, and supported grant types.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "OIDC configuration",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/.well-known/oauth-protected-resource": {
      get: {
        operationId: "getOauthProtectedResource",
        summary: "OAuth Protected Resource metadata (RFC 9728)",
        description: "OAuth Protected Resource Metadata declaring which authorization servers can issue tokens for this API and the required scopes.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "Protected resource metadata",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    // OpenID Connect Discovery - proxy to Auth0
    app.get("/.well-known/openid-configuration", (c) => {
      const oidcConfig = {
        issuer: `https://${config.AUTH0_DOMAIN}/`,
        authorization_endpoint: `https://${config.AUTH0_DOMAIN}/authorize`,
        token_endpoint: `https://${config.AUTH0_DOMAIN}/oauth/token`,
        userinfo_endpoint: `https://${config.AUTH0_DOMAIN}/userinfo`,
        jwks_uri: `https://${config.AUTH0_DOMAIN}/.well-known/jwks.json`,
        response_types_supported: ["code", "token", "id_token", "code token", "code id_token", "token id_token", "code token id_token"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "profile", "email"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        claims_supported: ["sub", "email", "email_verified", "name", "picture"],
        grant_types_supported: ["authorization_code", "implicit", "refresh_token"],
      };

      c.header("Content-Type", "application/json");
      c.header("Cache-Control", "public, max-age=86400");
      c.header("Access-Control-Allow-Origin", "*");
      return c.json(oidcConfig);
    });

    // OAuth Protected Resource Metadata (RFC 9728)
    app.get("/.well-known/oauth-protected-resource", (c) => {
      const protectedResource = {
        resource: config.APP_BASE_URL,
        authorization_servers: [`https://${config.AUTH0_DOMAIN}/`],
        scopes_supported: ["openid", "profile", "email"],
        bearer_methods_supported: ["header"],
        resource_documentation: `${config.APP_BASE_URL}/api/docs`,
      };

      c.header("Content-Type", "application/json");
      c.header("Cache-Control", "public, max-age=86400");
      c.header("Access-Control-Allow-Origin", "*");
      return c.json(protectedResource);
    });
  },
});
