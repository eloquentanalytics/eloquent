# probe — feature-detection prober

> Triangulation hub. This doc links spec ↔ impl ↔ test ↔ task (see §10).
> **This is the SPEC leg only.** The test and src legs follow under the trinity
> discipline; the triple is **not yet frozen.** Where this spec describes a
> contract no code implements yet it is `spec-leads`, consistent with the
> catalog-site banner in `SPEC.md`.

## 1. Purpose and stance

`probe` makes a surface's `detection_rule` **executable** instead of prose. Given
a **target** (a service base URL) and a **feature** (a known surface pattern from
the catalog — `webmcp_surface`, `a2a_agent_card`, `llms_txt`,
`markdown_negotiation`, `mcp_server_card`, …), probe runs that feature's detection
over HTTP and decides whether the target actually supports it.

It has two uses. The second is primary:

1. **External capability detection.** Point probe at any base URL and discover
   which surface patterns it supports — generic feature detection against the
   known pattern library.
2. **Dogfooding (primary): probe our own services** (`surfaces`, `account`,
   `jobs`, `models`, `list`, `tail`, `lookup`, `polls`) to confirm that every
   surface and `access_pattern` they declare in the catalog is actually live and
   operational. Probe gathers telemetry from each run, feeds the catalog's
   health/exposure view, and supplies the "is it actually working" half of the
   evidence that drives `reserve → live` promotion (`SPEC.md catalog_schema`,
   `catalog_tools set_exposure`).

The headline deliverable a caller gets back is a **human-readable markdown report
of what was probed and what happened, returned as a completion** — LLM-style
narration, the same way the platform returns markdown elsewhere
(`markdown_negotiation_surface`). A structured per-feature result is also
available; the markdown narration is the headline.

Probe is a **read** capability. It observes; it does not mutate the catalog. It
is to the catalog what a smoke test is to a deploy: it tells you whether what the
catalog *claims* is true on the wire.

## 2. Model — target × feature → verdict

Probe is a function over two inputs to a verdict per feature:

```
probe(target, feature?) -> ProbeReport
  target  : service base URL (e.g. https://account.eloquentanalytics.com)
  feature : optional pattern_id; absent = probe every catalogued feature for the target
  verdict : supported | unsupported | degraded | error   (per feature / access_pattern)
```

The grain a probe **targets** is the `access_pattern`, not the `surface`. The
`access_pattern` is already the differentiable unit
(`SPEC.md catalog_schema → access_pattern`): it carries a `detection_rule` (the
observable signature — path / method / header / tag) and a `tag` (the value
stamped into `surface_activation.access_pattern`). A surface with several access
patterns is probed once per pattern; a surface's verdict is the rollup of its
patterns' verdicts (worst-wins: any `error` makes the surface `error`, any
`unsupported`/`degraded` propagates per §5).

### 2a. The executable detection descriptor (`spec-leads`)

Today `detection_rule` is free prose ("GET request to /api/surfaces", "Request
with Accept: text/markdown header receives text/markdown response"). For probe to
execute it, a detection must become machine-runnable.

**Recommendation: a structured `probe_descriptor` stored alongside the prose
`detection_rule` in the surface / access_pattern `metadata` jsonb.** Keep the
prose `detection_rule` (and `access_pattern.tag`) exactly as they are — they
remain the human-readable companion and the catalog-page copy — and add a
sibling, machine-runnable descriptor under `metadata.probe`:

```ts
interface ProbeDescriptor {
  method: "GET" | "POST" | "HEAD" | "OPTIONS";
  path: string;                       // relative to target base URL
  headers?: Record<string, string>;   // e.g. { "Accept": "text/markdown" }
  body?: unknown;                      // for POST detections
  expects: {
    status?: number | number[];       // 200, or [200, 204]
    headers?: Record<string, string | RegExp>;  // header present / matches
    body_contains?: string;           // substring the body must include
    body_jsonpath?: { path: string; equals?: unknown; exists?: boolean }[];
    content_type?: string;            // e.g. "text/markdown", "application/json"
  };
  // Safety classification — see §8.
  effect?: "read" | "effectful";      // default "read"
  dry_run?: boolean;                  // when effectful, probe via the dry_run modifier
}
```

**Why descriptor-alongside-prose, and not the two alternatives:**

- *Not "derive from `openapi`/`artifacts`."* A surface's OpenAPI fragment
  describes request *shape*, not the *discriminating assertion* that proves the
  feature is live. `markdown_negotiation` is the clearest case: its OpenAPI says
  nothing — the whole feature is "send `Accept: text/markdown`, get a
  `text/markdown` body back." OpenAPI can seed a descriptor's `method`/`path`,
  but the `expects` assertion is exactly the prose `detection_rule` formalized,
  which no schema carries. Deriving would re-encode the prose anyway, less
  precisely.
- *Not "replace the prose."* The prose `detection_rule` is the catalog page's
  human copy and the llms.txt narration; deleting it to store a JSON blob would
  regress `web-agent.md §5` and `generateSurfacesMarkdown`. The two coexist: prose
  for humans and the page, `probe` for the runner. The prose remains the source
  of truth for *what* is detected; the descriptor is the *how*, and the two are
  expected to agree (an impl-review check could diff them).

The descriptor lives where the rest of `SurfaceMetadata` lives — the catalog
`surface.metadata` / `access_pattern.metadata` jsonb (`db/surfaces-catalog.sql`).
No new column: the catalog already stores opaque metadata, and `register_surface`
/ `register_access_pattern` already upsert whatever metadata a service sends, so a
service adds `metadata.probe` to its registration with no schema change. A surface
with no `probe_descriptor` is **not probeable** — probe reports it `skipped` with
reason `no_descriptor` rather than guessing.

## 3. What probe reads from the catalog

Probe is a catalog **reader**. It calls the catalog-site read tools to learn the
universe of features and access patterns to test (`SPEC.md catalog_tools`):

- `list_surfaces({ service?, exposure? })` — the surfaces for a target, each with
  its nested `access_patterns[]` and applicable `modifiers[]`. For self-probing,
  filter by `service`. To probe held-back patterns (promotion evidence), pass
  `{ exposure: "all" }` so `reserve` and `experiment` rows are included — the one
  place probe deliberately reaches past the default `live` filter, because the
  reserve→live evidence loop is exactly about patterns not yet live (§7).
- `list_modifiers({ exposure? })` — the cross-cutting aspects
  (`markdown_negotiation`, `dry_run`, cost headers) to check against the surfaces
  they `applies_to` (§5).
- `get_surface({ pattern_id, service? })` — for a single-feature probe.

For an **external** target with no catalog rows of its own, probe falls back to
the **known pattern library**: the descriptors of the framework's
`builtinSurfaces` plus any catalogued patterns, run speculatively against the
target's base URL. This is how probe answers "does *that* site expose an A2A card
/ llms.txt / MCP card?" — it tries each well-known detection and records what
responds. (In-process, probe reads these via `listSurfaces()` /
`collectTools()`; over the wire it reads them from the surfaces catalog site.)

Probe never assumes a catalog row's claim is true — reading the catalog tells it
*what to test*, not *what the answer is*. The whole point is to detect drift
between the declared catalog and the live wire.

## 4. Self-probing / dogfooding (the primary use)

Self-probing is the reason probe exists. The loop:

1. For each of our services, `list_surfaces({ service, exposure: "all" })` to get
   every declared surface + access_pattern, including reserve/experiment.
2. For each access_pattern with a `probe_descriptor`, execute the descriptor
   against the service's base URL (§2a, §6).
3. Emit telemetry per run (§6 — the `probe` flag rides the standard
   `surface_activation` event with the pattern's `tag` as `access_pattern`).
4. Roll the verdicts into a per-service health view and the markdown completion
   (§5).
5. Feed the result into the exposure loop (§7): a reserve pattern that probes
   `supported` across cohorts is promotion evidence; a `live` pattern that probes
   `unsupported`/`error` is an incident.

This makes the catalog **self-verifying**: every service POSTs its catalog on boot
(`SPEC.md boot_registration`), and probe independently confirms each registered
affordance is actually answering. A surface that registered but no longer
answers — a route removed in a refactor, a discovery document that 404s after a
config change — shows up as a red probe against a `live` row, which is precisely
the drift the persisted catalog could otherwise hide.

Self-probing runs **rate-bounded and unattended** (§9). Because our own
descriptors are authored by us, their `effect`/`dry_run` classification is
trustworthy, so the full self-probe fleet is safe to schedule.

## 5. Output

Probe returns **both** a structured result and a markdown completion. The
structured result is the queryable record; the markdown completion is the
headline an agent/LLM consumer reads.

### 5a. Structured result

```ts
type Verdict = "supported" | "unsupported" | "degraded" | "error" | "skipped";

interface AccessPatternProbe {
  service: string;
  pattern_id: string;
  access_key: string;
  tag?: string;                 // access_pattern.tag, stamped into telemetry
  verdict: Verdict;
  evidence: {
    method: string;
    path: string;
    status?: number;            // observed HTTP status
    latency_ms?: number;
    assertion: string;          // which expects clause passed/failed, in words
    reason?: string;            // for unsupported/error/skipped (e.g. "no_descriptor")
  };
  exposure: "reserve" | "experiment" | "live" | "deprecated";
}

interface SurfaceProbe {
  pattern_id: string;
  verdict: Verdict;             // rollup of its access patterns (worst-wins)
  access_patterns: AccessPatternProbe[];
}

interface ModifierProbe {
  modifier_id: string;
  applies_to: "all" | string[];
  verdict: Verdict;
}

interface ProbeReport {
  target: string;
  service?: string;             // set for self-probes
  probed_at: string;            // ISO timestamp
  surfaces: SurfaceProbe[];
  modifiers: ModifierProbe[];
  summary: { supported: number; unsupported: number; degraded: number; error: number; skipped: number };
  verdict: "healthy" | "degraded" | "incident";  // closing roll-up
  markdown: string;             // the completion (§5b)
}
```

Verdict semantics, mapped to the platform's `outcome` vocabulary
(`SPEC.md telemetry`):

- **`supported`** — the descriptor ran and every `expects` assertion passed
  (`outcome: ok`).
- **`degraded`** — the feature answered but a soft assertion failed (e.g. correct
  status, missing optional header) or latency breached a budget. Reachable but
  not fully conformant.
- **`unsupported`** — the target answered cleanly that the feature is absent (a
  clean `404`, an `Accept` negotiation that returned the un-negotiated type). The
  feature is genuinely not there; this is a *valid* answer for an external probe,
  and an *incident* for a `live` self-probe.
- **`error`** — the probe could not get a clean answer (connection refused,
  timeout, `5xx`). Distinct from `unsupported`: error is "couldn't tell,"
  unsupported is "told us no."
- **`skipped`** — no `probe_descriptor`, or skipped for safety (effectful without
  `dry_run`, §8/§9), with `reason`.

The **closing roll-up** maps to the target's posture: `healthy` (all live
patterns `supported`), `degraded` (any live pattern `degraded`, none failing),
`incident` (any live pattern `unsupported`/`error`).

### 5b. The markdown completion

Framed as a **completion** so an agent/LLM consumer gets prose, not a status code
to re-narrate. Shape: a summary line, then one block per surface with ✓/✗/~ +
evidence, a modifiers section, and a closing health verdict. Example self-probe of
`account`:

```markdown
# Probe report — account (https://account.eloquentanalytics.com)
Probed 7 surfaces / 11 access patterns at 2026-06-13T14:40:00Z.
**6 supported · 1 degraded · 0 unsupported · 0 error · 1 skipped → degraded.**

## Surfaces

### ✓ agent_homepage — supported
- `GET /` → 200 in 38ms. Body contains the service decision object. ✓

### ✓ llms_txt — supported
- `GET /llms.txt` → 200, `content-type: text/plain` in 21ms. Lists 7 surfaces. ✓

### ~ markdown_negotiation — degraded
- `GET /` with `Accept: text/markdown` → 200 in 44ms, but `content-type` was
  `text/html`, not `text/markdown`. Negotiation did not fire. Soft-fail: the
  page served, but the modifier is not honored here. ✗ content_type

### ✓ a2a_delegation_surface — supported
- `GET /.well-known/agent.json` → 200, valid card, `skills[]` non-empty in 29ms. ✓
- `POST /api/a2a/tasks/send` (dry_run) → 202 in 51ms. Task endpoint live. ✓

### · stripe_checkout_surface — skipped
- effectful descriptor, no dry_run path declared — not probed unattended. (no money spent)

## Modifiers
- `dry_run` (applies_to: all) — honored on a2a task send. ✓
- `markdown_negotiation` (applies_to: all) — NOT honored on `/` (see above). ✗

## Verdict: degraded
One live modifier (markdown negotiation) is registered but not answering on this
target. Everything else the catalog claims for `account` is operational. The
markdown surface row should either be fixed or moved out of `live`.
```

The markdown is generated from the structured result, so the two cannot disagree.
A caller that wants the data uses `ProbeReport`; a caller that wants the story
reads `ProbeReport.markdown`. When probe is invoked through the
`markdown_negotiation` modifier (`Accept: text/markdown`), the completion *is* the
response body; otherwise the full `ProbeReport` serializes as JSON with `markdown`
as one field.

## 6. Telemetry

**Recommendation: reuse `surface_activation`, marked as probe-originated — do not
add a dedicated `probe_run` event.** Each descriptor execution is, on the wire, a
real request that hits a real surface on the target; modeling it as anything other
than a `surface_activation` would split the health signal across two streams and
break the "one stream, one dashboard" invariant (`SPEC.md telemetry`,
`telemetry_spec_details`).

How probe runs land in the stream:

- A probe of access_pattern *P* emits a `surface_activation` with
  `surface_id` = P's `pattern_id`, `access_pattern` = P's `tag` (the field already
  being added to `SurfaceActivationEvent`), and the observed `status` / `latency_ms`
  / `outcome`. The verdict→`outcome` mapping is §5a.
- The event is **marked as probe-originated** so probe traffic is separable from
  organic traffic in queries. Two equivalent markers, pick the cheaper:
  - the request carries a reserved tag/header (e.g. `X-Eloquent-Probe: 1`, or a
    `?via=probe` param) that the *target's* activation middleware records as the
    `access_pattern` discriminator — making probe a first-class affordance with
    its own `tag`; **or**
  - a `probe: true` field on the emitted event from the *probe runner's* own
    telemetry sink.

  Recommend the **request-side marker** (header/param): it means the target's
  existing activation middleware attributes the probe correctly with no change to
  the event schema beyond `access_pattern`, and it survives whether probe runs
  in-process or over the wire. The probe runner additionally records its own
  `ProbeReport` row for the catalog health view.

Because probe traffic is tagged, queries can compute, per `(service,
pattern_id, access_key)`, the recent probe outcome distribution — the
queryable health/operational signal that feeds the catalog page's exposure view
and the promotion evidence (§7). Probe self-traffic must be excluded from
organic-usage analytics by filtering on the probe marker, so it never inflates
"which surface did agents actually reach for."

## 7. Relationship to exposure & experiment evidence

Probe supplies the **operational** half of the promote/retire evidence; experiment
uptake supplies the **demand** half. They meet at `set_exposure`
(`SPEC.md catalog_tools`).

- **`reserve → live` promotion.** A `reserve` access_pattern that probes
  `supported` consistently across the cohorts an `experiment` assigns is *evidence
  it is operational*. Combined with a concluded experiment whose `decision` is
  `promote` (`surfaces.experiment`), that authorizes the `set_exposure(…, 'live')`
  call. Probe answers "does it actually work?"; the experiment answers "do people
  use it / which variant wins?". Promotion needs both; probe is the gate that
  stops a green experiment from promoting a pattern that 500s.
- **`live` incident detection.** A `live` access_pattern that probes
  `unsupported` or `error` is an incident: the catalog claims it is served, the
  wire says otherwise. This is the signal to fix the surface or
  `set_exposure(…, 'reserve' | 'deprecated')` — drift between the declared catalog
  and reality, caught automatically.
- **`experiment` cohorts.** When an `access_pattern.experiment_id` is set, probe
  can run the descriptor per cohort variant (the experiment's `variants` /
  `cohort_rule`), so "probes green across cohorts" is checkable per arm, not just
  in aggregate.

Probe does **not** call `set_exposure` itself — it is read-only (§1). It produces
the evidence (the `ProbeReport` + the tagged telemetry); a human or a separate
promotion runner reads that evidence and makes the mutate call behind the internal
gate. Keeping probe read-only preserves the write-isolation invariant: nothing
that merely *observes* the platform may *change* the catalog.

## 8. Safety

Probing makes real HTTP requests against real services. The rules:

- **Read-only / free detections run unattended.** A descriptor with
  `effect: "read"` (the default) — `GET`/`HEAD`/`OPTIONS`, or a `POST` that the
  surface defines as free and side-effect-free — is safe to run on a schedule.
- **Effectful or money-spending detections must go through `dry_run` or be
  explicitly opted in.** A descriptor marked `effect: "effectful"` (anything that
  charges, writes, or triggers a paid model call — the Stripe/x402 payment
  surfaces, the `llm` "complete" tool, `POST /api/a2a/tasks/send`) is probed
  **only** via the `dry_run` modifier (`speculative_execution_dry_run`,
  `SPEC.md catalog_schema → modifier`), which exercises the path without the
  effect. If no `dry_run` path is declared for an effectful descriptor, probe
  reports it `skipped` with reason `effectful_no_dry_run` — **it never triggers a
  paid or destructive action just to "detect" it.** This is the cardinal safety
  rule.
- **External targets respect robots and rate limits.** When probing a target we
  do not own, probe honors `robots.txt` (it can probe `/robots.txt` first and
  obey it), sends a self-identifying `User-Agent`, and rate-limits per host. It
  does not hammer an external site to enumerate the pattern library.
- **Self-probing is rate-bounded.** The self-probe fleet runs with a per-service
  request budget and jittered scheduling so probe traffic never resembles a load
  test against our own services (§9).
- **No credentials beyond read scope.** Probe authenticates as an anonymous /
  read principal for read surfaces (most probes hit free/read surfaces — §1). It
  does not hold mutate credentials; it cannot, by construction, write anything.

## 9. Invocation & shape

**Recommendation: probe is a surfaces TOOL backed by a handler, plus a thin runner
that schedules self-probes.** Both, with one implementation:

- **As a tool.** `probe({ target, feature? })` is a read tool on the catalog
  site's `Backend.handlers`, exposed over the API and MCP and discoverable like
  every other tool (`readOnlyHint: true`, `openWorldHint: true` — it reaches
  external targets). A coding agent calls it to feature-detect any base URL and
  gets the markdown completion back. Its `ToolDescriptor` lives on
  `Backend.descriptors` (`SPEC.md backend`), so it appears in the MCP card and
  OpenAPI. The handler returns plain `ProbeReport` data; a request-side presenter
  serves the `markdown` field when `Accept: text/markdown` is negotiated, else the
  full JSON (`SPEC.md dispatch` step 4).
- **As a runner.** A thin internal health-runner (cron / CLI) iterates our service
  fleet and calls the same `probe` handler in-process for each, writing the
  `ProbeReport`s to the catalog health view. This is the unattended self-probe
  path (§4). It is a scheduler around the handler, not a second implementation.

**Auth / principal.** Probing *reads*. The tool resolves an anonymous / read
principal (`{ kind: "anonymous" }` for the catalog site, per `catalog_site`);
most probes hit free/read surfaces. The runner runs in-container with the
surfaces role's SELECT grant for reading the catalog, and no mutate credential
(§7, §8) — it produces evidence, it does not promote.

## 10. Files / cross-refs

| leg | path |
| --- | --- |
| spec | `spec/probe.md` (this file) |
| impl | `src/probe/` — forthcoming (handler + descriptor runner + report generator); not yet written |
| test | `test/probe/` — forthcoming; not yet written |
| task | project:eloquent `skill_probe_feature_detection_prober` — uuid `92d9abdf-9196-4b8a-8332-90ececbc2dbd` (numeric ids drift; reference by uuid/slug per task 234) |

**Triple status: spec-only.** Only the spec leg exists. The src and test legs are
forthcoming under the trinity discipline (`SPEC.md` banner; the impl subagent
commits spec → test → src and freezes with `trinity-commit`). Until then this
document is `spec-leads` and does not yet describe running behavior.

## See also

- Library protocol + catalog model: `spec/SPEC.md`
  (`catalog_schema`, `catalog_tools`, `telemetry`, `tracing_mechanism`,
  `boot_registration`).
- Catalog DDL (where `probe_descriptor` rides in `metadata`):
  `db/surfaces-catalog.sql`.
- Detection-rule / access-pattern framing: `spec/web-agent.md`.
- The markdown-completion posture: `spec/markdown_negotiation_surface.md`.
- The `dry_run` safety path: `spec/speculative_execution_dry_run.md`.
- Site wiring: `spec/website.md`.
