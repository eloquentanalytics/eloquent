import type { SurfaceRegistration } from "./types.js";

export const oauthDiscoverySurface: SurfaceRegistration = {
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
};
