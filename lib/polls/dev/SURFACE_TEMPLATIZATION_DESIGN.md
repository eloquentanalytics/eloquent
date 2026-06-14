# Surface templatization design (debulk_4 scoping)

Status: design-only proposal. Nothing here is implemented. Scopes the
`polls_debulk_4` task: shrink `lib/polls/src/surfaces/` (~4229 LOC across 45
files) by pushing the repeated surface shape into a shared template/factory in
`lib/surfaces`, so each polls module collapses to the data that is actually
unique to it.

This document (1) categorizes the 45 modules, (2) proposes the factory API and
where it lives, (3) sketches before/after for one representative module, and
(4) proposes a batched, dependency-ordered task breakdown for the owner to
approve. It does not change any surface, spec, or framework source.

---

## 1. What is actually there today

`lib/polls/src/surfaces/` holds **45 files = 43 surface modules + 2 infra
files** (`index.ts` barrel, `registry.ts`). Every surface module is a
self-registering side-effect import: it calls `registerSurface({ metadata,
openapi?, mount? })` against the **polls-local** registry in
`lib/polls/src/surfaces/registry.ts`. That local registry defines its own copy
of `SurfaceMetadata` / `SurfaceRegistration` and is **Hono-coupled** — `mount`
takes a `Hono` app, handlers use `c.json/c.text/c.header`, and an activation
proxy wraps every route to emit telemetry.

The consumption points the migration must preserve are:

- `mountAllSurfaces(app)` — called from `lib/polls/src/app.ts:120`; also mounts
  `GET /api/surfaces` (returns `listSurfaces()`).
- `collectOpenApiPaths()` — merged into the OpenAPI doc at
  `lib/polls/src/routes/openapi.ts:608`.
- `generateSurfacesMarkdown()` — rendered into `/llms.txt` and `/llms-full.txt`
  at `lib/polls/src/routes/llms.ts:228,237`.
- The surface-activation middleware in `lib/polls/src/lib/surface-events.ts`
  (wrapped per-surface by the registry proxy).

### The decisive context: lib/surfaces already has the neutral twins

`lib/surfaces/src/surfaces/` already ships **41 framework-neutral surface
modules** built against the canonical `SurfaceRegistration` in
`lib/surfaces/src/types.ts` (mount takes a `SurfaceRouter` + `MountContext`,
handlers use the neutral `RequestContext`). `builtinSurfaces` in
`lib/surfaces/src/surfaces/index.ts` is an explicit, ordered array, and the
batch comments ("Pure document surfaces", "Interactive surfaces",
"Browser/middleware surfaces") show this migration was **already done once for
lib/surfaces' own catalog service.** polls simply never adopted them — it still
carries the old Hono-coupled copies.

So `polls_debulk_4` is **not** a greenfield "invent a template" task. It is two
things:

1. **Generalize the repeated shape** that the neutral twins still hand-write
   (each still spells out a full `mount` closure for what is really "serve this
   document at this path with these cache headers + this OpenAPI stanza"). Add a
   small factory to `lib/surfaces` so document/header surfaces become data.
2. **Migrate polls off its private Hono registry** onto `eloquentsurfaces` +
   the factory, deleting the duplicated copies.

Normalized name reconciliation (stripping the `_surface` suffix polls uses but
lib/surfaces dropped) shows **~29 of the 43 polls modules already have a
neutral lib/surfaces twin**; ~14 are polls-only and need a neutral
equivalent built (most are trivial metadata-only, see §2 cat A and the
polls-only list in §6).

This matters for the task breakdown: for the ~29 with twins the work is
"point polls at the existing builtin (+ poll-specific override) and delete the
copy", not "rewrite from scratch".

---

## 2. The 43 modules, categorized

Counts are mechanical (presence of `mount(`, `openapi:`, `app.use(`, route
count). Categories are ordered by how cleanly they templatize.

| Cat | Shape | Count | What's unique per module | Templatizes to |
|-----|-------|------:|--------------------------|----------------|
| **A** | metadata-only (no `mount`, no `openapi`) | **10** | just the `SurfaceMetadata` literal | a plain `SurfaceRegistration` object, no factory needed |
| **B** | metadata + `openapi` + GET route serving a document | **23** | path, the document body builder, content-type, cache TTL, the OpenAPI stanza | **the factory** (`documentSurface`) — this is the boilerplate target |
| **C** | metadata + route handler, no `openapi` | **3** | richer route logic (multi-route HTML, diagnostic endpoints, signature checks) | stays mostly custom `mount`; may borrow factory helpers |
| **D** | header/middleware pass-through (`app.use`, no terminal route) | **6** | the predicate for "which responses" + the header(s) to stamp | a thin `headerSurface` / pass-through factory (secondary) |
| **E** | declaration-only (`openapi` but no `mount`) | **1** | OpenAPI fragment only (`free_unauthenticated_quick_poll`) | plain object + factory for the openapi half |

Total 43. (The 2 infra files — `index.ts`, `registry.ts` — are handled
separately in §5: `registry.ts` is deleted, `index.ts` is rewritten as an
explicit array.)

### Category A — metadata-only (10)
`canonical_api_surface`, `cli_wrapper`, `installable_client_libraries`,
`llms_txt_and_markdown_docs_surface`, `mcp_tool_annotations_surface`,
`mcp_tool_surface`, `package_registry_presence`, `react_web_ui`,
`schema_org_webapi_surface`, `zero_context_invocation`.
These are 14–23 LOC each, pure documentation of a capability surfaced
elsewhere. No factory needed; they just need to be neutral
`SurfaceRegistration` objects in an array. Asserted en masse by
`tests/unit/surfaces/metadata-only-surfaces.test.ts`.

### Category B — metadata + openapi + document route (23) — the boilerplate target
`a2a_agent_card_alias_surface`, `a2a_delegation_surface`,
`agent_skills_index_surface`, `api_catalog_surface`,
`asyncapi_event_api_surface`, `behavioral_profile_risk_posture`,
`composable_graph_export`, `cost_aware_invocation`, `discovery_metadata_cards`,
`feedback_loop_endpoint`, `intent_signature_matching`,
`machine_readable_recovery_guidance`, `machine_readable_reputation_surface`,
`mcp_server_card_surface`, `model_variant_seo_surface`, `robots_txt_surface`,
`schema_first_routing_descriptions`, `sdk_generated_examples_and_quickstarts`,
`sitemap_xml_surface`, `speculative_execution_dry_run`,
`streaming_status_partial_progress`, `typed_client_download_surface`,
`user_home_mirror_skills`.
Each repeats the same six things: a metadata literal, an `openapi` stanza that
is 90% identical (operationId, summary, `tags: ["Discovery"]`, a single 200
response with one content-type), and a `mount` that registers **one GET** and
returns a body with `Content-Type` + `Cache-Control: public, max-age=86400`.
The body builder is the only genuinely unique part. A handful (`a2a_delegation`,
`feedback_loop`, `composable_graph`, `model_variant_seo`,
`machine_readable_reputation`) add a second route or a POST and will pass extra
routes to the factory or keep one custom route alongside the templated one.

### Category C — route handler, no openapi (3)
`static_anonymous_html` (4 HTML routes), `web_bot_auth_surface` (a `use`
middleware + a diagnostic GET), `webmcp_surface` (1 route, richer body).
These stay custom `mount` bodies. They benefit from the neutral `RequestContext`
migration but not much from the document factory.

### Category D — header / pass-through middleware (6)
`content_signal_http_header_surface`, `idempotency_key_retry_safety_surface`,
`link_headers_surface`, `markdown_negotiation_surface`,
`markdown_token_budget_header_surface`, `ratelimit_quota_headers_surface`.
Each is an `app.use(path, async (c, next) => { await next(); <stamp headers
conditionally> })`. The neutral framework already models this as a
**pass-through** surface (`surface_role: "passthrough"`, `ctx.hasActed()`,
`ctx.markActivated()` in `types.ts`). A secondary `headerSurface` factory
(predicate + header map) covers the 3 pure-header ones
(`content_signal`, `ratelimit_quota`, `markdown_token_budget`); the other 3
(`idempotency`, `link_headers`, `markdown_negotiation`) carry enough logic to
stay custom pass-throughs. Treat the D factory as optional/stretch.

### Category E — declaration-only openapi (1)
`free_unauthenticated_quick_poll` — `openapi` fragment + no `mount` (the actual
route lives in the poll routes). Becomes a plain object using the factory's
openapi helper only.

**Net:** the factory directly debulks **Category B (23 modules)** and the
openapi half of **A/E**; that is where the ~3500 LOC + 32-test churn estimate
comes from. C and D are migrated-but-not-templatized.

---

## 3. Proposed factory API

### Where it lives
In `lib/surfaces`, a new module `src/surfaces/factory.ts`, exported from the
package root (`eloquentsurfaces`). It produces `SurfaceRegistration` objects
using only the neutral `types.ts` contract — **no Hono import**, consistent
with the framework's dependency-free core rule (`types.ts` header, package
`exports` map). polls consumes it via the existing `"eloquentsurfaces":
"file:../surfaces"` dependency.

It must NOT live in polls: the whole point of debulk_4 (and the "surfaces is the
shared platform" invariant) is that the repeated shape is platform-owned.

### Primary factory: `documentSurface` (covers Category B)

```ts
// lib/surfaces/src/surfaces/factory.ts
import type {
  SurfaceMetadata, SurfaceRegistration, SurfaceRouter,
  MountContext, RequestContext,
} from "../types.js";

export interface DocumentSurfaceSpec {
  /** The full SurfaceMetadata literal (unchanged from today). */
  metadata: SurfaceMetadata;

  /** Single served path, e.g. "/.well-known/api-catalog". */
  path: string;
  /** HTTP method. Default "get". */
  method?: "get" | "post";

  /** Response media type, e.g. "application/json", "text/plain; charset=utf-8". */
  contentType: string;
  /** Cache-Control value. Default "public, max-age=86400" (the value 21/23 B-modules already use). */
  cacheControl?: string | null;

  /**
   * Builds the response body from mount config + the live request. Returns a
   * string (text/xml/html) or a JSON-serializable value. `cfg` is the
   * MountContext config (baseUrl, serviceName, ...) so body builders stop
   * importing polls' `config` singleton directly.
   */
  body: (cfg: MountContext["config"], ctx: RequestContext) => unknown;

  /**
   * OpenAPI stanza. Either pass a ready `openapi` map, or let the factory
   * synthesize the canonical Discovery stanza from these fields (covers the
   * 90%-identical case): { operationId, summary, description }.
   */
  openapi?:
    | Record<string, object>
    | { operationId: string; summary: string; description: string; tags?: string[] };

  /** Extra path aliases that serve the same body (e.g. mcp.json / server-card.json). */
  aliases?: string[];

  /** Optional additional routes for the ~5 B-modules with a second endpoint. */
  extraRoutes?: (router: SurfaceRouter, cfg: MountContext["config"]) => void;
}

export function documentSurface(spec: DocumentSurfaceSpec): SurfaceRegistration;
```

`documentSurface` returns a `SurfaceRegistration` whose `mount` registers the
GET (+ aliases), sets `Content-Type` and `Cache-Control`, JSON-encodes object
bodies / passes strings through, and whose `openapi` is either the passed map or
a synthesized `{ [path]: { [method]: { operationId, summary, description, tags:
["Discovery"], responses: { "200": { content: { [contentType]: { schema } } }}}}}`.

### Secondary factory: `headerSurface` (covers 3 of Category D) — stretch

```ts
export interface HeaderSurfaceSpec {
  metadata: SurfaceMetadata;
  /** Path glob to attach to, e.g. "*", "/api/*". */
  match: string;
  /** Given the finished response, return headers to stamp (or null to skip). */
  headers: (ctx: RequestContext) => Record<string, string> | null;
}
export function headerSurface(spec: HeaderSurfaceSpec): SurfaceRegistration;
```

This is a pass-through registration (`router.use(match, ...)`,
`ctx.markActivated()` when it stamps). Optional for debulk_4 — list as a stretch
task so the owner can defer it.

### What lives where

- **lib/surfaces owns:** `documentSurface`, (stretch) `headerSurface`, the
  canonical OpenAPI-stanza synthesis, the default cache TTL, the neutral
  registry/mount/telemetry (already there).
- **Each polls module passes in:** its `metadata` literal, its `path`,
  `contentType`, and the `body` builder (the unique part). That is it for
  Category B.

---

## 4. Before / after — one representative module

`api_catalog_surface.ts` today (87 LOC, abridged):

```ts
import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: { pattern_id: "api_catalog_surface", category: "emerging", /* ... */ },
  openapi: {
    "/.well-known/api-catalog": {
      get: {
        operationId: "getApiCatalog",
        summary: "API catalog (RFC 9727)",
        description: "RFC 9727 API catalog in linkset+json ...",
        tags: ["Discovery"],
        responses: { "200": { description: "API catalog linkset",
          content: { "application/linkset+json": { schema: { type: "object" } } } } },
      },
    },
  },
  mount(app: Hono) {
    app.get("/.well-known/api-catalog", (c) => {
      const baseUrl = config.APP_BASE_URL;
      const catalog = { linkset: [ /* ...~40 lines of link data... */ ] };
      return new Response(JSON.stringify(catalog), {
        headers: { "Content-Type": "application/linkset+json",
                   "Cache-Control": "public, max-age=86400" },
      });
    });
  },
});
```

After (neutral object built by the factory; ~40 LOC, all of it the unique
linkset data):

```ts
import { documentSurface } from "eloquentsurfaces";
import type { SurfaceRegistration } from "eloquentsurfaces";

export const apiCatalogSurface: SurfaceRegistration = documentSurface({
  metadata: { pattern_id: "api_catalog_surface", category: "emerging", /* ... */ },
  path: "/.well-known/api-catalog",
  contentType: "application/linkset+json",
  openapi: {
    operationId: "getApiCatalog",
    summary: "API catalog (RFC 9727)",
    description: "RFC 9727 API catalog in linkset+json ...",
  },
  body: (cfg) => ({
    linkset: [ /* ...the same ~40 lines of link data, now reading cfg.baseUrl... */ ],
  }),
});
```

Gone per module: the `Hono` import, the `registerSurface` side-effect call, the
hand-written `Content-Type`/`Cache-Control`, the `new Response(JSON.stringify())`
ceremony, and the verbose nested OpenAPI `responses` block (synthesized). Two
structural wins fall out: (a) bodies read `cfg.baseUrl` from `MountContext`
instead of importing polls' `config` singleton — decoupling the surfaces from
polls internals; (b) modules become **exported objects**, not side-effecting
imports, so `index.ts` registers them explicitly in a deterministic order (the
pattern lib/surfaces already uses).

---

## 5. Backward-compat, registration, and the two-registry problem

This is the part the owner must weigh, because it determines blast radius.

1. **Two registries exist.** polls registers into its OWN
   `lib/polls/src/surfaces/registry.ts`; lib/surfaces has its own neutral
   registry. The clean end state is: polls deletes its local registry and uses
   `registerSurface` / `listSurfaces` / `collectOpenApiPaths` /
   `generateSurfacesMarkdown` **from `eloquentsurfaces`**, mounting via the
   Hono adapter (`eloquentsurfaces/hono`) the way the catalog service does.
   polls already imports `eloquentsurfaces/hono` for logging, so the adapter is
   on the table.

2. **The activation proxy.** polls' `registry.ts` wraps every route in
   `createSurfaceActivationMiddleware` via a Hono Proxy. The neutral framework
   already does per-surface tracing in its `registerSurface`/mount path
   (`tracer.ts`, `surface_role`). The migration must confirm the neutral
   tracer emits the **same** `SurfaceActivationEvent` shape polls'
   `surface-events.ts` produces (it is the same interface in `types.ts`), and
   that `surface-activation.test.ts` still passes. If they diverge, that is a
   reconcile sub-task, not a silent swap.

3. **`pattern_id` stability is a hard constraint.** Tests and `/api/surfaces`
   assert exact `pattern_id`s (`canonical_api_surface`,
   `mcp_server_card_surface`, ...). The neutral twins use **different** ids
   (`mcp_server_card`, no `_surface`). The migration must **keep polls'
   existing ids** (override the twin's metadata, or register polls-named
   wrappers). Renaming ids is out of scope and would break the metadata-only
   test, llms.txt content, and any external consumer of `/api/surfaces`.

4. **Path/body parity.** The neutral twins are simplified (e.g.
   `robots_txt.ts` has a shorter body than polls' `robots_txt_surface.ts`).
   Migration is **not** "adopt the twin verbatim" — it is "feed polls' exact
   current body into the factory" so `/robots.txt`, `/sitemap.xml`, etc. return
   byte-stable output. Where polls wants the richer body, the body builder
   carries it; the twin is a starting point, not the contract.

5. **`config.APP_BASE_URL` → `MountContext.config.baseUrl`.** Many bodies read
   polls' `config` singleton. The factory passes `cfg` instead. The polls
   `mountAll` call site must supply a `SurfacesConfig` with `baseUrl`,
   `serviceName`, etc. derived from polls' `config`. One-time wiring change in
   `app.ts`.

Recommended **incremental, non-breaking** sequence: introduce the factory and
the neutral registration **behind the same public functions** polls already
calls (`mountAllSurfaces`, `collectOpenApiPaths`, `generateSurfacesMarkdown`),
migrate in batches, and keep the polls-local `registry.ts` as a thin
re-export/shim until the last batch lands — then delete it. That keeps every
intermediate commit green.

---

## 6. Test strategy

The existing **31 surface unit tests + `openapi-surfaces.test.ts` integration
test** (the "32 tests" in the estimate) are the safety net and the parity
oracle. They drive the live app (`app.request("/robots.txt")`,
`app.request("/api/surfaces")`), so they are **behavior tests, not
implementation tests** — they should pass **unchanged** across the migration if
parity holds. Strategy:

1. **Freeze the oracle first.** Before any migration, run the full polls suite
   and snapshot the bodies of every B-category endpoint (`/robots.txt`,
   `/sitemap.xml`, `/.well-known/*`, etc.) and the `/api/surfaces` +
   `/api/openapi.json` payloads. These snapshots are the parity contract.
2. **Per-batch, keep tests green.** Each migration batch must leave the existing
   tests passing with **no edits** (parity). If a test needs editing, that is a
   signal the body or `pattern_id` drifted — investigate, don't rubber-stamp.
3. **New tests live in lib/surfaces** for the factory itself: `documentSurface`
   produces correct content-type, cache header, synthesized OpenAPI stanza, and
   alias routes; `headerSurface` stamps conditionally and marks activation.
   These are unit tests on the factory, framework-side.
4. **One consolidation opportunity.** The 10 Category-A modules are already
   covered by one parametrized test (`metadata-only-surfaces.test.ts`). After
   migration, the per-module B tests that only assert "registered + right
   category + serves 200 with content-type X" can optionally fold into a
   parametrized table too — but that is cleanup, gated behind parity, and should
   be its own task so it never masks a regression.

**Polls-only modules needing a new neutral twin** (no lib/surfaces equivalent
today; mostly Category A so trivial): `a2a_agent_card_alias`,
`asyncapi_event_api`, `canonical_api`, `cli_wrapper`,
`content_signal_http_header`, `idempotency_key_retry_safety`,
`installable_client_libraries`, `markdown_token_budget_header`, `mcp_tool`,
`mcp_tool_annotations`, `ratelimit_quota_headers`, `react_web_ui`,
`schema_org_webapi`, `typed_client_download`.

---

## 7. Proposed task breakdown

Batched, dependency-ordered. The owner approves before any task is created in
Taskwarrior. "Kind" follows the repo's entry-skill vocabulary: this is a
source-led internal refactor that does not change the service's external
contract, so the cross-service framework work and the polls migration are
**+upgrade** (HOW changes, WHAT promised stays); the new factory capability in
lib/surfaces is **+implement** (a genuinely new export). Models: Opus for the
cross-service framework design + first migration batch (sets the pattern);
Sonnet for the mechanical follow-on batches and the metadata-only sweep.

| # | slug | description | service(s) | kind | model | depends |
|---|------|-------------|-----------|------|-------|---------|
| 1 | `surfaces_document_factory` | Add `documentSurface` factory (+ canonical OpenAPI-stanza synth, default cache TTL) to `lib/surfaces`, export from root; unit tests on the factory. | lib/surfaces | +implement | Opus | — |
| 2 | `polls_surfaces_registry_shim` | Re-point polls `surfaces/registry.ts` to re-export `registerSurface`/`listSurfaces`/`collectOpenApiPaths`/`generateSurfacesMarkdown` from `eloquentsurfaces`; wire `SurfacesConfig` (baseUrl/serviceName) in `app.ts`; keep `pattern_id`s + activation telemetry parity. No body changes yet. | lib/polls (+lib/surfaces) | +upgrade | Opus | 1 |
| 3 | `polls_surfaces_migrate_b1` | Migrate Category-B batch 1 (8) onto the factory: `robots_txt`, `sitemap_xml`, `api_catalog`, `mcp_server_card`, `agent_skills_index`, `schema_first_routing_descriptions`, `discovery_metadata_cards`, `machine_readable_recovery_guidance`. Byte-parity against snapshots. | lib/polls | +upgrade | Opus | 2 |
| 4 | `polls_surfaces_migrate_b2` | Category-B batch 2 (8): `machine_readable_reputation`, `cost_aware_invocation`, `intent_signature_matching`, `speculative_execution_dry_run`, `streaming_status_partial_progress`, `sdk_generated_examples_and_quickstarts`, `typed_client_download`, `behavioral_profile_risk_posture`. | lib/polls | +upgrade | Sonnet | 3 |
| 5 | `polls_surfaces_migrate_b3` | Category-B batch 3 (7, incl. the multi-route ones via `extraRoutes`): `a2a_agent_card_alias`, `a2a_delegation`, `composable_graph_export`, `feedback_loop_endpoint`, `model_variant_seo`, `user_home_mirror_skills`, `asyncapi_event_api`. | lib/polls | +upgrade | Sonnet | 3 |
| 6 | `polls_surfaces_metadata_sweep` | Convert the 10 Category-A metadata-only + the 1 Category-E declaration-only (`free_unauthenticated_quick_poll`) to neutral exported objects; rewrite `index.ts` as an explicit ordered array; delete dead side-effect imports. | lib/polls | +upgrade | Sonnet | 2 |
| 7 | `polls_surfaces_custom_c` | Migrate the 3 Category-C custom-route modules (`static_anonymous_html`, `web_bot_auth_surface`, `webmcp_surface`) onto the neutral `RequestContext`/`SurfaceRouter` (custom mounts, no factory). | lib/polls | +upgrade | Sonnet | 2 |
| 8 | `surfaces_header_factory` | (Stretch) Add `headerSurface` pass-through factory to `lib/surfaces`; migrate the 3 pure-header Category-D modules (`content_signal_http_header`, `ratelimit_quota_headers`, `markdown_token_budget_header`). Leave the 3 logic-heavy D modules as custom pass-throughs. | lib/surfaces, lib/polls | +implement | Sonnet | 1, 2 |
| 9 | `polls_surfaces_dropregistry` | Delete polls-local `registry.ts` + `surface-events.ts` once all surfaces are migrated; confirm activation telemetry comes wholly from the neutral tracer; final parity run of all 32 tests. | lib/polls (+lib/surfaces) | +upgrade | Opus | 3,4,5,6,7 |
| 10 | `polls_surfaces_test_consolidation` | (Cleanup, gated on parity) Fold the now-uniform Category-B per-module unit tests into parametrized tables alongside the existing metadata-only test; remove redundant assertions. | lib/polls | +upgrade | Sonnet | 9 |

Batches 3/4/5 are siblings (all depend on the shim, task 2 → factory wiring in
task 2's `app.ts` change) and can run in parallel once task 2 lands; tasks 6
and 7 are also parallel-with-the-B-batches. Task 9 is the join point. Tasks 8
and 10 are explicitly optional/stretch so the owner can ship the core debulk
without them.

---

## 8. Decisions the owner must make before implementation

1. **Adopt the neutral twins or keep polls' bodies?** The neutral
   `lib/surfaces` twins are simplified. Default recommendation: **keep polls'
   exact current bodies** (parity), use the twins only as the factory shape.
   Adopting the twins' content verbatim would change `/robots.txt` etc. output
   and is a product decision, not a refactor.
2. **`pattern_id` policy.** Confirm polls keeps its `*_surface` ids (recommended
   — renaming breaks tests, llms.txt, and `/api/surfaces` consumers). If the
   owner wants to converge polls' ids onto the neutral names, that is a separate
   breaking task with a redirect/alias window, not part of debulk_4.
3. **Adapter swap scope.** Does polls move its surface mounting fully onto
   `eloquentsurfaces/hono` + the neutral registry (task 9 deletes the local
   registry), or stop at "factory builds the objects, polls' own
   `mountAllSurfaces` still mounts them"? Full swap is cleaner and is what
   "surfaces is the platform" implies, but it touches the activation-telemetry
   path — confirm the neutral tracer's event shape matches before committing to
   task 9.
4. **Scope of the D (header) factory.** Include `headerSurface` (task 8) in
   debulk_4 or defer? It is a smaller win (6 modules, half of them stay custom)
   and is cleanly separable.
5. **kind tag for the framework factory.** Task 1 is tagged `+implement` (new
   capability); the rest `+upgrade`. If the owner prefers the whole effort move
   as one kind for the backlog loop, fold task 1 into `+upgrade` and note the
   new export in the lib/surfaces spec.
