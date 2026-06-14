/**
 * eloquentsurfaces — core public API. Framework-free: this module (and
 * everything it transitively imports) pulls in NO web framework. The Hono
 * adapter lives at `eloquentsurfaces/hono`; the static-asset helpers at
 * `eloquentsurfaces/static`; the shared pino logger at `eloquentsurfaces/logger`.
 *
 * The deployable catalog service is wired through `src/service.ts` (the
 * ServiceModule contract every monorepo service implements). See
 * spec/website.md §ServiceModule contract.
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
  edgeErrorHandler,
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

// Hooks — cross-service integration helpers fired from a host service's request
// lifecycle. Currently unused on main (tail self-hosts Auth0); brought over
// from worktree-surfaces-bootstrap so consumers can adopt the alternative
// design without rewriting the hook.
export { autoWhitelistOwner } from "./hooks/tail-whitelist.js";
export type { TailAutoWhitelistConfig } from "./hooks/tail-whitelist.js";

// Persisted catalog data layer + tools (Part 2 catalog_site). The store runs
// over a small `Sql` adapter against the surfaces.* tables; the Backend exposes
// it as the catalog_tools fleet. Live pg wiring + the internal-gate HTTP mount
// are wired by the deployable (out of scope here).
export { createCatalogStore } from "./catalog/data.js";
export type { CatalogStore, Sql as CatalogSql } from "./catalog/data.js";
export {
  createCatalogBackend,
  catalogToolDescriptors,
  CATALOG_READ_TOOLS,
  CATALOG_MUTATE_TOOLS,
} from "./catalog/tools.js";
export { matchesCohort, fingerprintBucket } from "./catalog/cohort.js";
// Live Postgres adapter + boot self-registration for the catalog site.
export { createCatalogConnection } from "./catalog/sql-adapter.js";
export type { CatalogConnection } from "./catalog/sql-adapter.js";
export {
  registerSelfCatalog,
  fleetToRegisterArgs,
  surfaceToRegisterArgs,
} from "./catalog/boot.js";
export type { BootRegistrationOptions } from "./catalog/boot.js";
export { renderCatalogAgentHomepage } from "./catalog/homepage.js";
export type {
  AccessPattern,
  CatalogSurface,
  Category,
  CohortRule,
  Exposure,
  ExposureFilter,
  Experiment,
  FingerprintCohortRule,
  GetSurfaceArgs,
  ListModifiersArgs,
  ListSurfacesArgs,
  Modifier,
  RegisterAccessPatternArgs,
  RegisterModifierArgs,
  RegisterSurfaceArgs,
  SetExposureArgs,
  UpdateSurfaceArgs,
  UpsertExperimentArgs,
} from "./catalog/types.js";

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

// documentSurface — factory for the Category-B surface shape (metadata + one
// GET document route + the canonical OpenAPI Discovery stanza + default cache
// TTL). Framework-neutral; any host imports it from the package root. See
// spec/SPEC.md → surface_factory.
export { documentSurface } from "./surfaces/factory.js";
export type { DocumentSurfaceSpec, DocumentOpenApiSpec } from "./surfaces/factory.js";
