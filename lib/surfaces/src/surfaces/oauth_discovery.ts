import type { SurfaceRegistration } from "../types.js";

export const oauthDiscoverySurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "oauth_discovery",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "OAuth protected resource metadata (RFC 9728) and OIDC discovery (RFC 8414)",
    user_story:
      "As an agent attempting to authenticate, I fetch /.well-known/oauth-protected-resource and /.well-known/openid-configuration to discover the authorization server and endpoints, because these RFCs standardize OAuth discovery.",
    artifacts: ["GET /.well-known/oauth-protected-resource", "GET /.well-known/openid-configuration"],
    detection_rule: "GET request to /.well-known/oauth-protected-resource or /.well-known/openid-configuration",
    standard_refs: ["RFC 8414", "RFC 9728", "OpenID Connect Discovery 1.0"],
  },
  openapi: {
    "/.well-known/oauth-protected-resource": {
      get: {
        operationId: "getOauthProtectedResource",
        summary: "OAuth Protected Resource metadata (RFC 9728)",
        description: "Declares which authorization servers can issue tokens for this resource.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "Protected resource metadata", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    const base = config.baseUrl.replace(/\/$/, "");
    const authServer = config.authServer?.replace(/\/$/, "");

    router.get("/.well-known/oauth-protected-resource", (ctx) => {
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      ctx.setHeader("Access-Control-Allow-Origin", "*");
      return ctx.json({
        resource: base,
        authorization_servers: authServer ? [authServer] : [],
        bearer_methods_supported: ["header"],
        resource_documentation: `${base}/llms.txt`,
      });
    });

    // Only advertise OIDC discovery when an auth server is configured.
    if (authServer) {
      router.get("/.well-known/openid-configuration", (ctx) => {
        ctx.setHeader("Cache-Control", "public, max-age=86400");
        ctx.setHeader("Access-Control-Allow-Origin", "*");
        return ctx.json({
          issuer: `${authServer}/`,
          authorization_endpoint: `${authServer}/authorize`,
          token_endpoint: `${authServer}/oauth/token`,
          jwks_uri: `${authServer}/.well-known/jwks.json`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          scopes_supported: ["openid", "profile", "email"],
        });
      });
    }
  },
};
