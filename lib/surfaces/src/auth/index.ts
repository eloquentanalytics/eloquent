/**
 * eloquentsurfaces/auth — the one platform-auth implementation (spec
 * lib/surfaces/spec/auth.md). Every service adopts this module; account
 * remains the data owner. The dependency direction is fixed: account imports
 * surfaces, never the reverse.
 */

// §2 key crypto
export {
  KEY_PREFIX,
  generateKey,
  hashKey,
  hasKeyPrefix,
  extractKeyPrefix,
} from "./keys.js";

// §3 bearer-key validation
export { createKeyValidator } from "./validator.js";
export type {
  Sql,
  AuthResult,
  KeyValidator,
  KeyValidatorOptions,
} from "./validator.js";

// §3.3 middleware + accessor
export { createAuthMiddleware, getAuth, EQ_AUTH_KEY } from "./middleware.js";
export type { AuthMiddlewareOptions } from "./middleware.js";

// §4 OIDC + sealed sessions
export { createOidcAuth, isRelativePath } from "./oidc.js";
export type { OidcAuth, OidcAuthOptions } from "./oidc.js";
export {
  sealSession,
  unsealSession,
  getCookie,
  setSessionCookie,
  clearCookie,
  buildSessionCookie,
  SESSION_TTL_SECONDS,
} from "./session.js";
export type { SessionBase } from "./session.js";

// §5 web gate
export { createWebGate } from "./web-gate.js";
export type { WebGateOptions } from "./web-gate.js";

// §6 account client
export { AccountClient, AccountClientError } from "./account-client.js";
export type {
  AccountClientOptions,
  CallCtx,
  ProvisionSpecialistInput,
  CreateSpecialistInput,
  AgentSpecialistInput,
  MeterInput,
  CreditInput,
  EnsureCustomerInput,
  HoldInput,
  SettleInput,
} from "./account-client.js";

// §7 principal bridging
export { principalFromAuth } from "./principal.js";
export type { AuthContextLike } from "./principal.js";
export type { Principal } from "../types.js";
