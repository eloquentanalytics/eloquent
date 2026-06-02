# Eloquent Surfaces — Edge Content Moderation Gate

Status: draft / design
Audience: whoever implements the moderation gate in `eloquentsurfaces`
Companion: `dev/SPEC.md` (the module spec this slots into — section names below in
`code_font` refer to that document, e.g. `dispatch`, `telemetry`, `error_handling`)

> Search tag: **`SURFACE-MODERATION-EDGE-GATE`** — grep this string to find this
> spec and every request, event, or commit tied to the edge moderation work. The
> feature itself also stamps this marker onto request scope and the activation
> event (see `marking_the_request`) so a moderated request is searchable in the
> telemetry stream after the fact, not just at the moment it is classified.

## what_this_is

A content-moderation classifier that runs **at the edge of the request pipeline,
after the surface infrastructure has logged the inbound content but before any
backend tool is invoked.** It is a gate, not a surface and not a tool: it sits on
the one seam in the spine where the normalized content already exists (so it can
be classified and logged) but no work has happened yet (so it can still block).

In the spine from `dev/SPEC.md`:

```
inbound request -> [surface: match + normalize] -> tool_call -> [MODERATION GATE] -> backend handler -> response
                          |                                            |
                          +-> activation event                        +-> moderation labels stamped onto request scope
                                                                            (read back into the activation event; see telemetry)
```

Concretely, the gate lives **inside `dispatch`**, between step 2 ("record intent"
— the point where `ctx.dispatch` stamps `call.tool` into request scope and the
content is now logged/attributable) and step 3 ("invoke" — calling
`handler(call, ctx)`). That is the only place in the architecture where all three
preconditions hold at once: the content is normalized into a `ToolCall`, it has
been recorded for telemetry, and the handler has not yet run. Putting the gate
anywhere earlier means classifying an un-normalized request; anywhere later means
the tool already executed and the block is useless.

This is **new design.** Neither `eloquentsurfaces` nor the reference Eloquent Poll
repo has any content classifier today (the existing `classifyUserAgent` in
`/Users/philipodonnell/Projects/eloquentpoll/src/lib/surface-events.ts` classifies
the *client* — bot/agent/browser — not the *content*, and is unrelated). Expect to
build this, not extract it.

### what it is not

- Not a surface. It registers no path matcher, emits no `surface_activation`
  event of its own, and is not in `builtinSurfaces`. It is a gate on the
  execution seam (see `two_layers_paradigm` in `dev/SPEC.md`): one classifier
  call shared by every tool-routing surface, not one middleware per surface.
- Not a tool / `Backend` handler. It does not answer a `ToolCall`; it inspects
  one in flight and decides whether the real handler may run.
- Not a replacement for auth. `UnauthorizedError` is about *who* is calling;
  moderation is about *what* the content is. They are orthogonal and both can
  reject the same request.

## the_model

The recommended classifier is **`KoalaAI/Text-Moderation`**, run as an
**int8-quantized ONNX model (~143 MB)** through **Transformers.js** in-process,
sized to run on a **Render Standard instance (2 GB RAM)**.

| property            | value                                                          |
| ------------------- | -------------------------------------------------------------- |
| model               | `KoalaAI/Text-Moderation`                                      |
| format              | ONNX, int8 quantized                                           |
| artifact size       | ~143 MB                                                        |
| runtime             | Transformers.js (`@xenova/transformers` / `@huggingface/transformers`) |
| deploy target       | Render Standard, 2 GB RAM                                       |
| inference           | in-process, CPU, synchronous to the dispatch path              |

### why this model

It was recommended as the **only standalone classifier that covers the full
category spec in one model** — no ensembling, no per-category model fleet. Its
label set maps 1:1 onto the categories this project requires:

| project category    | KoalaAI label | meaning                              |
| ------------------- | ------------- | ------------------------------------ |
| sexual              | `S`           | sexual content                       |
| sexual/minors       | `S3`          | sexual content involving minors      |
| hate                | `H`           | hateful content                      |
| hate/threatening    | `H2`          | hateful + threatening                |
| violence            | `V`           | violent content                      |
| violence/graphic    | `V2`          | graphic violence                     |
| harassment          | `HR`          | harassment                           |
| self-harm           | `SH`          | self-harm                            |
| (none)              | `OK`          | no flagged category                  |

The single-model property is the reason to choose it over a multi-model setup:
one 143 MB artifact, one warm-up, one inference call per request, one memory
budget to reason about — which is what makes the 2 GB Render Standard sizing
viable (see `deployment`).

## domain_model

Three new value types. Keep them this small; they mirror the model's output, not
a general moderation framework.

```ts
// One category score from the classifier.
export interface ModerationLabel {
  /** Canonical category, e.g. "sexual", "sexual/minors", "violence/graphic". */
  category: ModerationCategory;
  /** Model confidence in [0,1] for this category. */
  score: number;
  /** Whether `score` crossed this category's configured threshold. */
  flagged: boolean;
}

export type ModerationCategory =
  | "sexual" | "sexual/minors"
  | "hate" | "hate/threatening"
  | "violence" | "violence/graphic"
  | "harassment" | "self-harm";

export type ModerationVerdict = "allow" | "block" | "skip";

// The full result for one classified ToolCall.
export interface ModerationResult {
  verdict: ModerationVerdict;
  /** Categories that crossed threshold (empty when verdict === "allow"). */
  flagged: ModerationCategory[];
  /** All category scores, sorted desc, regardless of threshold — for telemetry. */
  labels: ModerationLabel[];
  /** Highest single category score across all labels. */
  maxScore: number;
  /** Classifier wall-time for this call, ms (separate from dispatch latency). */
  latency_ms: number;
  /** "skip" reason when verdict === "skip" (e.g. "no_text", "disabled", "fail_open"). */
  reason?: string;
}
```

`verdict: "skip"` is a first-class outcome, not an error: it covers the case
where there is nothing to classify (a discovery/header request never reaches the
gate; a tool call with no free text), where moderation is disabled by config, and
where the classifier itself failed and the configured `failureMode` is
`fail-open` (see `failure_modes`).

## where_it_runs — dispatch integration

The gate is a library-owned step inside `ctx.dispatch(call)`, inserted into the
sequence from `dispatch` in `dev/SPEC.md`:

1. **Resolve.** `backend.handlers[call.tool]` — unchanged.
2. **Record intent.** Stamp `call.tool` into request scope — unchanged. *After
   this step the content is logged/attributable; this is the "content has been
   logged by the surface infrastructure" line the gate sits behind.*
3. **Moderate (NEW).** Extract the moderatable text from `call.args` (see
   `text_extraction`), run the classifier, build a `ModerationResult`, and stamp
   it onto request scope (see `marking_the_request`). Then:
   - `verdict === "allow"` or `"skip"` → continue to step 4.
   - `verdict === "block"` → **throw `ModerationError`** (see `error_handling`).
     The handler never runs. The throw propagates exactly like any other typed
     error: the per-surface traced wrapper catches it, maps it through
     `commonErrorHandler`, and the activation event still emits in its `finally`
     — now carrying the moderation labels and `outcome: "rejected"`.
4. **Invoke.** `handler(call, ctx)` — unchanged, reached only on allow/skip.
5. **Present.** Unchanged.

Two ordering invariants this depends on, both already guaranteed by the base
spec, so the gate inherits them rather than re-establishing them:

- The gate runs **after** record-intent, so a *blocked* request is still logged
  with its tool name and moderation labels. We never silently drop a request we
  refused — blocking is itself a recorded, searchable event.
- Error mapping happens **inside the traced wrapper's `catch`** (see
  `tracing_mechanism` in `dev/SPEC.md`), so `ModerationError` sets `status` (451)
  and `outcome` (`rejected`) *before* the `finally` emits. If the gate threw and
  mapping lived at the app edge, the event would emit with the pre-error default
  status and the block would not be attributable. This is why the gate must throw
  a typed error rather than hand-building a `Response`.

The gate is invoked centrally in `dispatch`, so a surface author gets moderation
for free — they call `ctx.dispatch(call)` as they already do, and never see the
classifier. A surface may opt a specific tool out (see `configuration`), but the
default is moderate-everything-that-dispatches.

### text_extraction

The classifier needs text. `call.args` is `unknown` to the library, so the gate
cannot guess which fields are user content. Resolution: the **`ToolDescriptor`
declares its moderatable fields** (co-located with the handler on
`Backend.descriptors`, per `backend` in `dev/SPEC.md`), and the gate reads only
those:

```ts
export interface ToolDescriptor {
  // ...existing fields (name, description, inputSchema, ...)...
  /** JSON paths into `args` whose string values are user-supplied free text to
   *  moderate. Absent or [] => this tool produces no moderatable text => verdict
   *  "skip" (reason "no_text"). Explicit, so we never classify the wrong field
   *  (e.g. an opaque id) or miss the field that matters. */
  moderate?: string[];
}
```

This keeps the "surface owns normalization, backend owns the tool contract"
boundary intact: the field list lives with the tool that defines the args shape,
not on the gate. The extracted strings are concatenated (bounded by
`maxInputChars`, see `configuration`) into the single text the model classifies.

## marking_the_request

This is the **"mark the request so we can search for these later"** requirement,
made concrete. The gate marks the request at two layers, both keyed by the
existing `request_id` so a moderated request is joinable across the whole trace:

1. **Request scope.** The gate calls `ctx.set("moderation", result)` and
   `ctx.set("moderation_tag", "SURFACE-MODERATION-EDGE-GATE")`. Any downstream
   middleware, presenter, or error handler can read the verdict back without
   re-running the classifier.
2. **Activation event.** The telemetry layer reads the result back when it emits
   (same mechanism as the `tool` field today — surfaces never write the event
   directly; see `telemetry` in `dev/SPEC.md`). New fields on
   `SurfaceActivationEvent`:

```ts
// additions to SurfaceActivationEvent (see telemetry in dev/SPEC.md)
moderated: boolean;                 // gate ran (verdict allow|block; false on skip)
moderation_verdict?: ModerationVerdict;
moderation_flagged?: ModerationCategory[];  // categories over threshold ([] on allow)
moderation_max_score?: number;               // top category score
moderation_model?: string;                    // "KoalaAI/Text-Moderation@int8"
moderation_latency_ms?: number;               // classifier self-time
```

Because these land in the same event stream and the same sink as every other
activation, "show me every request flagged for `self-harm` last week," "which
surfaces produce the most `block`s," and "what is the classifier's p95 latency"
are all queries against one stream — no second logging path. A `block` is
recorded with the same fidelity as an `allow`; the request is never lost just
because it was refused.

The model emits a *full* score vector, so `moderation_flagged` (over threshold)
and `labels` (everything) are both retained: the verdict tells you what we acted
on, the raw scores let us retune thresholds later against real traffic without
re-running anything.

## error_handling

One new entry in the typed error taxonomy (see `error_handling` and
`public_api_sketch` in `dev/SPEC.md`). It is a **client/4xx, `rejected`** error,
because the content — not the server — is the reason for refusal:

```ts
export class ModerationError extends Error {  // -> 451, rejected
  constructor(
    message: string,
    public readonly result: ModerationResult,
  ) { super(message); }
}
```

- **Status 451 (Unavailable For Legal Reasons).** The semantically honest code
  for "we are refusing to process this content." (If 451 is undesirable for a
  given host, it is configurable; default 451.)
- **`outcome: "rejected"`**, consistent with the `rejected` = client/4xx split —
  telemetry and HTTP status never disagree (see `telemetry`).
- **`commonErrorHandler` maps it** to RFC 9457 `application/problem+json` with a
  stable `type` URI (e.g. `/problems/content-moderation`) and a body that lists
  the flagged categories (not the raw scores — do not leak the full vector to the
  caller; it stays in telemetry only). It sets `outcome` on request scope as the
  side effect the base spec already relies on.

Surfaces never construct this error themselves; the gate throws it from inside
`dispatch` and the shared error path handles the rest. A surface that wants to
present a moderation refusal differently can catch nothing special — it reads
`ctx.get("moderation")` if it wants the detail, but the default path is fully
handled.

## configuration

Moderation is configured through `SurfacesConfig` (see `public_api_sketch` in
`dev/SPEC.md`), so turning it on, tuning thresholds, and choosing failure
behavior is data, not code:

```ts
export interface SurfacesConfig {
  // ...existing fields...
  moderation?: ModerationConfig;
}

export interface ModerationConfig {
  enabled: boolean;                              // default true when block present
  model?: string;                                // default "KoalaAI/Text-Moderation"
  /** Per-category score threshold in [0,1] for `flagged`. Categories omitted
   *  here use `defaultThreshold`. `sexual/minors` should default low/zero-tol. */
  thresholds?: Partial<Record<ModerationCategory, number>>;
  defaultThreshold?: number;                     // default e.g. 0.5
  /** Categories that, when flagged, force verdict "block". Categories flagged but
   *  not in this set are recorded (searchable) but allowed through — "log don't
   *  block." Lets a host monitor before enforcing. */
  blockOn?: ModerationCategory[];                // default: all categories
  /** Tool names to skip entirely (verdict "skip", reason "disabled"). */
  exemptTools?: string[];
  maxInputChars?: number;                        // truncate extracted text; default e.g. 4000
  failureMode?: "fail-open" | "fail-closed";     // see failure_modes; default fail-open
}
```

Design choices worth stating:

- **`blockOn` separates detection from enforcement.** Every flagged category is
  *recorded* (searchable) regardless; `blockOn` decides which ones actually throw
  `ModerationError`. This is the "ship in monitor mode, then turn on enforcement"
  path — deploy with `blockOn: []` to log-only, watch the stream, then enforce.
- **`sexual/minors` is the one category to default to zero tolerance.** Set its
  threshold low and keep it in `blockOn` no matter the deployment posture.
- **Per-tool exemption** (`exemptTools`) covers tools whose args are never user
  free text (ids, structured config) so the gate does not waste a classifier call
  — though `ToolDescriptor.moderate` already short-circuits those via `"skip"`.

## failure_modes

The classifier is in-process and can fail (cold model, OOM, timeout, bad input).
`failureMode` decides what happens, and it is a real safety/availability
tradeoff, so it is explicit config, never an implicit default buried in code:

- **`fail-open` (default):** classifier error → `verdict: "skip"`, `reason:
  "fail_open"`, request proceeds to the handler. The event is still emitted with
  `moderated: false` and a recorded skip reason, so failures are *visible and
  searchable* — you can alert on a spike of `fail_open` skips. Chosen as default
  because a flaky classifier should not take down the whole service.
- **`fail-closed`:** classifier error → throw `ModerationError` (or a
  `BackendError` mapped to 503) so nothing un-classified reaches a tool. Use when
  the cost of letting unmoderated content through outweighs availability.

Either way the failure is logged in the same stream with the marker tag, so
"classifier is down" is a query, not a surprise.

## deployment

Sizing and lifecycle for the Render Standard (2 GB) target. The 143 MB int8
artifact and single-model design are what make 2 GB workable; treat these as
constraints, not suggestions:

- **Load once, at startup.** Initialize the Transformers.js pipeline during
  process boot (or first-touch with a guarded singleton), never per request. The
  int8 ONNX weights load into memory once; a per-request load would blow both
  latency and the memory budget.
- **Memory budget.** ~143 MB weights + Transformers.js/ONNX runtime overhead +
  the Node/Hono process. This fits in 2 GB with headroom; it would *not* fit
  alongside a second full-size model, which is the practical reason the
  single-model recommendation matters here and not just for simplicity.
- **Cold start.** Model load adds seconds to boot. On Render, this means the
  first request after a deploy (or after a scale-from-zero on plans that idle)
  waits on warm-up. Mitigate with a health check that does not pass until the
  pipeline is loaded, and/or a warm-up inference at boot. Document the cold-start
  cost; do not let it surface as a mysterious first-request timeout.
- **Inference latency is on the critical path.** The gate runs synchronously
  inside `dispatch`, before the tool. CPU int8 inference on short text is the
  budget here; record it as `moderation_latency_ms` (separate from the surface's
  `latency_ms`) so its contribution to end-to-end time is always visible and can
  be watched for regression.
- **Bound the input.** Enforce `maxInputChars` before inference so a
  pathologically long input cannot turn one request into a multi-second CPU
  stall. Truncation is recorded in the result `reason` when it happens.
- **CPU, not GPU.** The Render Standard target has no GPU; the int8 ONNX path is
  chosen precisely because it runs acceptably on CPU. Do not design around GPU
  acceleration for v1.

## package_layout (additions)

Slots into the layout in `dev/SPEC.md` without disturbing the dep-free-core
invariant — the classifier runtime is a dependency of the moderation module, and
the core re-exports only the types and the gate interface:

```
eloquentsurfaces/
  src/
    moderation/
      index.ts            # ModerationResult/Label/Category/Verdict types, ModerationError, config types
      gate.ts             # the dispatch-stage gate: extract text -> classify -> verdict -> mark request
      classifier.ts       # KoalaAI/Text-Moderation via Transformers.js: load-once pipeline, label mapping
      extract.ts          # text_extraction: read ToolDescriptor.moderate paths out of call.args
    tool-call.ts          # dispatch() gains step 3 (moderate) — calls into moderation/gate
    telemetry.ts          # SurfaceActivationEvent gains the moderation_* fields
```

Transformers.js / ONNX runtime is a dependency of `src/moderation/classifier.ts`
only. The gate and its types are framework-free and live in the core; the heavy
model runtime is isolated to one file so it can be lazy-loaded and so a host that
disables moderation does not pay for it.

## public_api_sketch (additions)

```ts
// eloquentsurfaces — moderation additions

export type ModerationCategory = /* the 8 categories above */;
export type ModerationVerdict = "allow" | "block" | "skip";
export interface ModerationLabel { category: ModerationCategory; score: number; flagged: boolean; }
export interface ModerationResult { verdict: ModerationVerdict; flagged: ModerationCategory[]; labels: ModerationLabel[]; maxScore: number; latency_ms: number; reason?: string; }
export interface ModerationConfig { /* see configuration */ }
export class ModerationError extends Error { result: ModerationResult; } // -> 451, rejected

// The gate, exposed for hosts that want to run it outside dispatch (rare) or test it.
export function createModerationGate(config: ModerationConfig): {
  moderate(text: string): Promise<ModerationResult>;
  ready(): Promise<void>;   // resolves when the model pipeline is loaded (warm-up / healthcheck)
};

// SurfacesConfig gains `moderation?: ModerationConfig`.
// ToolDescriptor gains `moderate?: string[]`.
// SurfaceActivationEvent gains the moderation_* fields (see marking_the_request).
// dispatch() gains the moderate step (see where_it_runs); no signature change for surfaces.
```

The surface-facing API is unchanged: a surface still just calls
`ctx.dispatch(call)`. Everything moderation does is behind that call.

## open_questions

1. **Threshold calibration.** The per-category defaults (especially
   `sexual/minors` zero-tolerance vs. the rest) need calibration against real
   traffic. Ship with conservative defaults + `blockOn: []` monitor mode so a
   host can tune from the recorded score vectors before enforcing.
2. **Multilingual coverage.** `KoalaAI/Text-Moderation` is primarily
   English-trained; non-English content may under-flag. Out of scope for v1 to
   solve, but record `moderation_model` on every event so a later model swap is a
   queryable before/after, not a guess.
3. **Concurrency / throughput.** One in-process CPU model serializing inference
   could become the bottleneck under load on a single 2 GB Standard instance.
   Open: queue depth limits, a small inference worker pool, or horizontal scaling
   across instances. Measure `moderation_latency_ms` p95 first; do not
   pre-optimize.
4. **Should the gate also moderate tool *output*?** This spec moderates input
   (the `ToolCall` args) only. Moderating handler results (e.g. an `llm` tool's
   hallucinated completion) is a plausible follow-on — same gate, applied on the
   present step — but is deliberately deferred; flag it here so it is not
   forgotten.
