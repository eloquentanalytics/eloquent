/**
 * eloquentsurfaces — core public API. Framework-free: this module (and
 * everything it transitively imports) pulls in NO web framework. The Hono
 * adapter lives at `eloquentsurfaces/hono`; the deployable demo at
 * `eloquentsurfaces/reference`.
 */

// Types
export type {
  AuthConfig,
  AdapterRuntime,
  Backend,
  ClientClassification,
  ClientType,
  ConfigurableRouter,
  DispatchResult,
  Distribution,
  Distributions,
  Handler,
  Middleware,
  MountAllOptions,
  MountContext,
  Presenter,
  Principal,
  RequestContext,
  ServiceProfile,
  ServiceProfileExample,
  SurfaceActivationEvent,
  SurfaceMetadata,
  SurfaceRegistration,
  SurfaceRouter,
  SurfaceUserType,
  SurfacesConfig,
  TelemetrySink,
  ToolAnnotations,
  ToolCall,
  ToolDescriptor,
  ToolHandler,
} from "./types.js";

// Error taxonomy + shared mapper
export {
  BackendError,
  ToolNotFoundError,
  UnauthorizedError,
  ValidationError,
  commonErrorHandler,
} from "./errors.js";

// Registry + lifecycle
export {
  collectOpenApiPaths,
  collectTools,
  generateSurfacesMarkdown,
  listSurfaces,
  mountAll,
  registerSurface,
  resetSurfaces,
} from "./registry.js";

// Telemetry helpers
export {
  addClientPatterns,
  classifyUserAgent,
  computeVisitorFingerprint,
  defaultSink,
  generateRequestId,
  setDefaultSinkLogger,
} from "./telemetry.js";

// Logger factory (pino-based; stdout-only, routed to journald via Docker).
export { createLogger } from "./logger.js";
export type { Logger, LoggerOptions } from "./logger.js";

// Dispatch + backend helpers
export { httpProxyHandler, runDispatch } from "./tool-call.js";

// Library-shipped surfaces (explicit array; see surfaces/index.ts).
// Account-federated surfaces are exported by name (not auto-mounted via the
// builtins array) so host services can register them explicitly when they
// provide the required tool handlers.
export {
  billingBalanceSurface,
  builtinSurfaces,
  siweWalletAuthSurface,
  stripeCheckoutSurface,
  x402DepositSurface,
} from "./surfaces/index.js";
