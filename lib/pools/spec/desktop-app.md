# Pool Desktop App — Specification

Specification for the downloadable desktop application that turns a
personal Mac (and, later, Windows / Linux) into a pool participant
with one click. The app is the convenience wrapper around the
otherwise-fiddly steps of running local inference, configuring
hosted-relay credentials, registering an enrollment with the pool,
and running the polling loop against `lib/jobs`.

The app is also the **trust anchor** for the pool's truthfulness-
verification stack. Because we control the installer, the inference
runtime, the model weights, and the network egress of the inference
subprocess, we can make claims about "what this specialist is running"
that a generic decentralized network cannot. Sections §13–§18 describe
that stack in detail.

This document describes what the app *is* and *does* — not how a
particular language expresses it. The reference implementation is in
Swift / SwiftUI for macOS, source-shipped at `lib/pools/src/desktop/`
and built separately. That subtree is structured like a standalone
repository so it can be lifted out, built, signed, notarized, and
distributed independently of the rest of the monorepo (§20).

---

## 1. Purpose

A pool participant who wants to run their own hardware faces a
sequence of unfun steps: install an inference runtime, download
model weights, expose a local API, register with the pool, sign the
contract, write a polling loop that pulls from `complete` and posts
results back, manage credentials for hosted-relay fallback, watch
earnings. Most participants don't have the patience.

The desktop app collapses that into a guided first-run:

1. Sign in to the pool with OAuth.
2. Pick the modes to run (`self_hosted`, `hosted_relay`, or both).
3. For self-hosted: pick from a curated model catalog; the app
   downloads weights, verifies their hash, configures the local
   runtime, and verifies inference works.
4. For hosted-relay: paste in OpenRouter / Together / Fireworks /
   Groq / Cerebras / DeepInfra credentials; the app verifies them.
5. Create one enrollment per running configuration. Sign the contract
   inline. Get the issued specialist API keys.
6. The app's polling daemon takes over: poll `complete` for work
   bound to the registered specialists, run inference, post results
   with an attestation envelope (§14), accrue earnings.

The UI is a small persistent menu-bar app plus a richer window for
configuration, model management, and the earnings dashboard. The
goal is "set it up once on a Sunday, forget about it, watch the
balance grow."

### 1.1 Scope

The app owns:

- Bundling, supervising, and updating the open-source inference
  runtime (§3).
- A curated local model catalog (§7) and the download / verify flow.
- The hosted-relay credential vault (§8) — stored in the OS keychain,
  never sent anywhere except the relevant upstream provider.
- The OAuth flow to `pools.eloquentanalytics.com` and the pool
  identity / enrollment management (§5).
- The polling daemon that drives one or more workers against
  `complete` (§9).
- The earnings, status, and log surfaces (§10).
- The auto-update channel (§11).
- The full verification stack (§13–§18): code signing, sandboxing,
  App Attest, model integrity, hardware self-attestation, periodic
  probes, transparency log.

The app does **not** own:

- Inference algorithms. The runtime does that.
- Pool-side data (identity, earnings ledger, cash-out) — only
  presentation of it. The pool service is authoritative.
- The work dispatch from `complete` — the app polls, it does not
  negotiate routing.
- Tax filing. Same as the pool service: payments processor handles
  it on its own onboarding flow.

### 1.2 Non-goals

- **Not a model marketplace.** Users do not browse arbitrary
  Hugging Face models. The curated catalog (§7) is the supported
  surface; arbitrary models are explicitly out of scope for v1.
- **Not a chat client.** The app does not let users talk to the
  models it runs. Inference happens only against pool-dispatched
  work.
- **Not a server.** The app runs on a single Mac for a single
  identity. It is not a multi-tenant inference server.
- **Not a closed-frontier broker.** Even though the credential vault
  could in principle hold an OpenAI key, the contract forbids using
  one to fulfill pool work, and the app's hosted-relay credential
  validator rejects closed-frontier vendor keys at the configuration
  step (§8). Pool spec §1.4 is the reason.

### 1.3 Open source and the trust model

The app is **fully open source**. The source tree at
`lib/pools/src/desktop/` is published verbatim under a permissive
license (MIT). Anyone can read every line, audit the inference loop,
audit the attestation code, audit the network egress, and verify
that the app does what this spec says.

Open source by itself does not solve the verification problem — a
forked binary could remove the integrity checks. The trust model is
therefore **open source + reproducible build + signed-by-us-only
attestation**:

- Source is public; anyone reads it. No hidden anti-features.
- The official release build is reproducible: given a tagged source
  commit and the pinned toolchain version, anyone can rebuild and
  verify the resulting binary's SHA-256 matches the published hash.
- Only the binary signed with Eloquent's Apple Developer ID gets a
  valid App Attest key (§14). Forked builds can run, but they
  cannot earn from the pool — the pool's attestation verification
  rejects assertions that don't trace back to our signed binary on a
  genuine Apple device.
- A public transparency log (§18) maps every release version to its
  source commit hash, its reproducible binary hash, and a snapshot
  of its entitlements and bundled dependency versions. Apple's
  Private Cloud Compute uses the same pattern; this app mirrors it
  for the participant-side compute.

Forks are welcomed — for experimentation, local-only inference,
modifications a participant prefers — they just don't participate
in the pool's earnings economy. The official-binary monopoly on
participation is preserved by signing, not by secrecy.

---

## 2. Distribution

The app is distributed three ways, in order of preference:

1. **Direct download** from `pools.eloquentanalytics.com/download`.
   A signed, notarized `.dmg` containing the universal binary
   (arm64 for Apple silicon — primary target; x86_64 is optional
   for v1 since Apple silicon is the assumed hardware for new
   participants).
2. **Homebrew cask** (`brew install --cask eloquent-pool`) once the
   formula is accepted. Same binary, same auto-update channel.
3. **Mac App Store** (later). The full sandboxing configuration
   (§13.5) is App-Store-compatible; the delay is operational
   (review cadence, in-app-purchase concerns around cash-out flows).

Code signing uses a Developer ID Application certificate registered
to Eloquent Analytics. Notarization through Apple's notary service
is mandatory; an un-notarized build is a release-blocker. The
notarization ticket is stapled to the `.dmg`.

The downloaded build is a single `.app` bundle, not an installer.
Drag to `/Applications` and launch. First-run sets up auto-launch
via a `LaunchAgent` (§9). The user is never prompted to enter an
admin password.

Each release publishes alongside the `.dmg`:

- The reproducible binary's SHA-256.
- The signed source-commit tag.
- The notarization ticket UUID.
- The transparency-log entry (§18).

---

## 3. Open-source dependencies

The app bundles or fetches the following open-source components. None
are forked or modified beyond configuration; all updates flow from
upstream. Each dependency's version is pinned in `Package.resolved`
and stamped in the transparency log (§18).

### 3.1 Inference runtime — Ollama

[Ollama](https://github.com/ollama/ollama) is the orchestration layer
for local model serving. The app uses it because:

- MIT-licensed and actively maintained.
- Mac-native, with a one-binary install and good Apple-silicon
  support out of the box.
- REST API on a Unix domain socket is OpenAI-compatible, so the
  polling daemon (§9) does not need a translation shim.
- Handles model registry, version pinning, and quantization variants.

The app supervises a **private** Ollama instance bound to a Unix
domain socket inside the app's container, never to a TCP port. The
instance is launched as a sandboxed child process with no network
egress entitlement (§13.6). It cannot reach the internet, period.

The Ollama binary is bundled with the `.app` in v1. Bundle hash is
recorded in the transparency log alongside the app's own binary
hash so an auditor can verify the exact upstream version shipped.

### 3.2 Apple-silicon-optimized inference — MLX (optional)

For models with a quality MLX port, the app may run them via
[MLX](https://github.com/ml-explore/mlx) through an `mlx-lm`-shaped
serving wrapper instead of Ollama. MLX is materially faster on Apple
silicon for supported models because of unified-memory tensor sharing.

The model catalog (§7) marks which entries have an MLX path. The
polling daemon does not care which runtime served the result; both
return OpenAI-shaped responses. Same sandboxing and signing apply.

### 3.3 Auto-update — Sparkle

[Sparkle](https://sparkle-project.org/) is the standard auto-update
framework for direct-download Mac apps. Used here for the application
shell itself; bundled Ollama / MLX are updated through the same
Sparkle release feed.

### 3.4 Keychain — `Security.framework`

Apple's Keychain is the credential vault for hosted-relay API keys
and the pool's specialist API keys. No third-party secret-storage
library is used.

### 3.5 Code signature verification — `Security.framework`

`SecStaticCodeCreateWithPath` + `SecStaticCodeCheckValidity` are
used at runtime to verify the bundled Ollama / MLX binaries before
launching them (§13.6). The check is enforced on every supervisor
start, not just at install time.

---

## 4. Persistent state

Three roots, separated by lifetime and sensitivity:

| Root                                                | Contents                                                                                   |
|-----------------------------------------------------|--------------------------------------------------------------------------------------------|
| `~/Library/Application Support/Eloquent Pool/`      | App config (selected modes, picked models, UI preferences, daemon state — JSON).            |
| `~/Library/Application Support/Eloquent Pool/models/` | Downloaded model weights (rooted here so they survive an app reinstall). Each weights file has a sibling `.sha256` manifest. |
| Keychain (`com.eloquentanalytics.pool`)             | OAuth session, specialist API keys, hosted-relay vendor keys, App Attest key handle.        |

Logs live under `~/Library/Logs/Eloquent Pool/` (Unified Logging
mirror plus rotated text files for the daemon).

Uninstall: dragging the `.app` to Trash removes the binary. Selecting
"Erase all data" from the menu also wipes Application Support and
Keychain entries. Models are large; the menu surface offers a
"keep models" option on uninstall so a reinstall is fast.

---

## 5. First-run flow

On first launch the app walks the user through a five-step setup. The
flow can be re-entered later via the "Configuration" menu item; each
step is independently editable.

### 5.1 Sign in

OAuth against `pools.eloquentanalytics.com`. The same Auth0 flow used
by the dashboard at `/app`. On success the app receives a sealed
session cookie and persists it in Keychain. It also fetches and stores
the resolved `identity_id`.

If the user is not yet KYC-verified, the app warns them and offers a
one-click button that opens the payments-processor onboarding URL
(`GET /api/identities/:id/kyc-link`) in the system browser. The setup
flow continues regardless — enrollments can be created in
`pending_review` and will auto-activate once KYC completes.

### 5.2 Pick modes

A simple multi-select: "Run open-weights models on this Mac"
(`self_hosted`), "Relay work through my hosted-provider account"
(`hosted_relay`), or both (`hybrid`). Each option has a one-line
explainer of what it means and what the participant will be eligible
for (Lane 1 / Lane 3 work).

The selection drives §5.3 and §5.4.

### 5.3 Self-hosted setup (if selected)

The model picker (§7) shows the curated catalog with one-card-per-
model. Each card displays:

- Model name and parameter count.
- Required RAM (the app reads installed RAM and grays out infeasible
  options).
- Estimated tokens/sec on this Mac (looked up from a coarse profile
  by chip generation, calibrated by a one-time benchmark at first
  run).
- The competence tags the model is good for.
- A "Download" button with the weight size and the published SHA-256
  prefix (shown so a careful user can compare with the
  transparency-log entry).

The user picks one or more models. The app downloads them via Ollama
(or fetches MLX weights, where applicable), verifies the SHA-256
against the catalog manifest (§15), and runs a smoke test (one
completion against a fixed prompt) to confirm each model loaded.

### 5.4 Hosted-relay setup (if selected)

A list of supported open-weights inference providers (OpenRouter,
Together, Fireworks, Groq, Cerebras, DeepInfra). For each, the user
pastes an API key. The app verifies the key by hitting the provider's
`GET /models` endpoint (or equivalent) and rejecting on auth failure.

Closed-frontier vendor keys are rejected at this step with a one-line
explanation pointing to the pool legal model: "OpenAI / Anthropic /
Google direct keys can't be used to fulfill pool work. Use one of the
supported open-weights providers."

Verified keys are stored in Keychain. The provider's name and the
key's prefix are stored in app config for display; the full key never
leaves Keychain except to be sent to the relevant upstream provider.

### 5.5 Create enrollments

The app prepares one enrollment per running configuration:

- One enrollment per selected self-hosted model.
- One enrollment per configured hosted-relay provider.

For each, the user picks a handle (the app suggests one based on
their identity email + model name) and a display name. The competence
tags are pre-populated from the catalog entry.

The app then walks through the contract acceptance UI (§5.6) once,
then submits all enrollments back-to-back via
`POST /api/identities/:id/enrollments` (one request per enrollment).
Each call returns a specialist API key, which the app immediately
stashes in Keychain. The plaintext keys are shown in a one-time-display
panel with a "Copy all to clipboard" affordance.

### 5.6 Contract acceptance

A single contract acceptance in-app covers all the enrollments
created in this run (each one references the same `contract_version`
returned by `GET /api/contracts/current`).

The contract text is rendered in a scrollable native text view (not
a web view — the app is not a browser). The user types their legal
name and ticks the "I accept" box before the Continue button enables.

After acceptance, the enrollments are created with
`contract_version` set and `contract_signed_at = now()`.

### 5.7 App Attest enrollment

Invisible to the user. After the first successful enrollment, the app
generates an App Attest key in the device's Secure Enclave (§14.1)
and registers it with the pool. The key is bound to this app on this
device; from now on every completion the app posts is signed with an
assertion derived from that key.

---

## 6. Steady-state UI

(Unchanged from prior draft — menu bar + main window. See §10 of the
prior revision in git history for details. Key surfaces: home,
enrollments, models, hosted relays, earnings, cash-out, logs.)

### 6.1 Menu bar

Persistent menu bar item shows status, balance, and a quick toggle
for pausing the polling loop. Clicking opens the main window.

### 6.2 Main window

Native window with sidebar nav. Sections mirror the dashboard at
`pools.eloquentanalytics.com/app` for cross-surface continuity.

---

## 7. Local model catalog

A curated list of open-weights models supported in v1. Each catalog
entry is a JSON blob fetched from
`pools.eloquentanalytics.com/api/desktop/catalog` at startup and
cached locally. The catalog is signed (detached signature from the
pool's release key); the app rejects unsigned or mismatched-signature
manifests.

### 7.1 Entry schema

```
{
  "id":                "llama-3.3-70b-instruct-q4",
  "displayName":       "Llama 3.3 70B Instruct (Q4)",
  "parameters":        70_000_000_000,
  "quantization":      "Q4_K_M",
  "weightsBytes":      42_000_000_000,
  "ramRequirementGB":  48,
  "competences":       ["chat", "summarization", "code-light"],
  "runtimes": [
    {
      "kind": "ollama",
      "modelId": "llama3.3:70b-instruct-q4_K_M",
      "weightsSHA256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "weightsURL": "https://cdn.eloquentanalytics.com/weights/llama3.3-70b-q4.bin"
    },
    {
      "kind": "mlx",
      "repo":     "mlx-community/Llama-3.3-70B-Instruct-MLX-4bit",
      "weightsSHA256": "..."
    }
  ],
  "minimumChip":       "M2",
  "tokensPerSec": {
    "M2_Pro":     8,
    "M3_Max":     14,
    "M4_Max":     20
  }
}
```

Catalog updates ship through the auto-update channel; users do not
re-pick models when the catalog refreshes. Deprecating an entry shows
a warning on the Models page but keeps existing enrollments running.

### 7.2 Why operator-curated

The pool's quality scoring depends on models that have a known
evaluation profile. Each catalog entry has been measured by the
operator against canary prompts (§13.x) so the pool can fingerprint
its outputs and detect drift. Arbitrary sideloaded models break that
assumption. v1 explicitly does not let users load custom GGUF /
safetensors files.

---

## 8. Hosted-relay credential vault

For each supported provider (§5.4), the app stores:

- The API key (Keychain).
- The key prefix (config, for display).
- The verification timestamp (config).
- A periodic re-verification status (config) — once per hour the
  daemon makes one cheap authenticated call (e.g. `GET /models`) to
  confirm the key still works. A persistent failure surfaces in the
  menu bar.

Closed-frontier vendor keys are rejected by domain at paste time:
attempts to paste a key matching `sk-ant-…`, `sk-…` (OpenAI shape),
or a Google API key are blocked with an in-line warning pointing to
`LEGAL_MODEL.md` Lane policy.

Credentials are never sent to `pools.eloquentanalytics.com` or
`jobs.eloquentanalytics.com` — they only flow to the upstream
provider directly, and only when the daemon (§9) executes a
hosted-relay fulfillment.

---

## 9. The polling daemon

The polling daemon is the long-running background process that
actually does the work. It runs inside the main app process on macOS
(the menu-bar app is always running; there's no separate daemon
binary in v1). A `LaunchAgent` plist registers the app to start at
login.

### 9.1 Loop shape

For each registered specialist (one per enrollment):

```
loop forever:
    job = POST /v1/jobs/next        (long-poll, 30s wait, with attestation header)
    if no job:
        sleep 1s; continue
    heartbeat in background every 15s
    challenge_nonce = job.attestation_nonce  # server-issued, replay-resistant
    try:
        result = run_inference(job.request, target_runtime)
        envelope = build_envelope(
            promptHash, outputHash, weightsHash, runtimeVersion, challenge_nonce
        )
        assertion = appAttest.assert(envelope)
        # Attestation is carried in dedicated HTTP headers (§14.3):
        #   X-Eq-Attestation-Envelope: base64(canonical envelope bytes)
        #   X-Eq-Attestation-Signature: base64(App Attest assertion blob)
        POST /v1/jobs/{id}/result   { result: result }
    except recoverable_error:
        POST /v1/jobs/{id}/release  { reason: error }
        sleep backoff; continue
    except fatal_error:
        POST /v1/jobs/{id}/result   { error: envelope }
```

Every result is accompanied by an App Attest assertion (§14)
signing the canonical envelope. The pool side verifies the assertion
before crediting the earning.

### 9.2 `run_inference` dispatch

The dispatch decision is per-enrollment, fixed at enrollment-creation
time:

- `self_hosted` enrollment → call the local Ollama / MLX runtime
  bound to the configured model. The runtime is a sandboxed
  subprocess with no network egress (§13.6); the app shell brokers
  the request and response over the Unix domain socket.
- `hosted_relay` enrollment → call the configured upstream provider
  with the Keychain-stored key, passing the request body through.
  The provider must serve the requested model alias; mismatches
  surface as a fatal error.

### 9.3 Heartbeat, lease, and graceful shutdown

As prior draft: 15s heartbeat against 30s lease default. On Quit,
the daemon releases all in-flight jobs explicitly before exiting,
to avoid quality-score penalties from lapsed leases.

---

## 10. Earnings, logs, and dashboard parity

The app reads from `pools.eloquentanalytics.com/api/*` for everything
display-related. It caches reads for 30s. Cash-out submission opens
the system browser to the web dashboard's signed-intent confirmation
flow — the native app intentionally does not re-implement the
sensitive-action ceremony from `web-human.md` §5.

---

## 11. Auto-update

Sparkle release feed at
`pools.eloquentanalytics.com/desktop/appcast.xml`. Checks on launch
and every 6 hours. Verifies signature on download. Defers
binary updates until the polling daemon is idle.

---

## 12. Logging and telemetry

Unified Logging for system-visible events. Rotated text logs under
`~/Library/Logs/Eloquent Pool/`. No prompt content, no completion
content, no credentials in logs. "Copy logs for support" runs a
redaction pass.

Three opt-in telemetry pings (crash, performance, daemon health) as
in the prior draft.

---

## 13. Security model

The security model is layered, with each layer defeatable in
isolation but compounding in practice. The threat we are defending
against is a participant who claims to run model X but is actually
relaying to a different (cheaper, worse) provider or to a different
model, then pocketing the spread. We are also defending against the
inverse: relaying a closed-frontier model in violation of
`LEGAL_MODEL.md`'s Lane 4 prohibition.

### 13.1 Threat model

**In scope.** A participant who:

- Modifies the inference runtime to relay to a hosted provider while
  claiming local inference.
- Swaps model weights to a different (smaller / different) model.
- Submits LLM output from a closed-frontier vendor key while
  claiming to use only permitted providers.
- Submits LLM output under a "human-served" label.
- Runs a forked, unmodified-binary clone of the app to game
  per-device fraud-detection signals.

**Out of scope.** A participant who:

- Compromises macOS itself (rooting the Mac, defeating SIP) to
  perform sustained in-memory tampering. The economics of this
  attack do not justify the per-machine cost for pool-scale
  earnings, but we acknowledge it is possible.
- Compromises Apple's App Attest CA infrastructure. If this happens,
  the entire mobile-app fraud-detection industry breaks at once;
  we are not the marginal victim.
- Compromises the Secure Enclave hardware. Same observation.

**The trust boundary** runs through three concentric perimeters:

1. **The signed app binary** — what we ship. Verified by Apple's
   Gatekeeper at install, by Hardened Runtime at every dynamic-
   library load, and by the pool's App Attest verification on every
   completion.
2. **The sandboxed inference subprocess** — what runs the model.
   Verified by code-signature check at supervisor launch, sandboxed
   by macOS to have no network egress, restricted to the Unix
   socket the parent provides.
3. **The model weights on disk** — what gets inferred. Verified by
   SHA-256 hash check at download and at every load.

A successful attack must defeat all three perimeters simultaneously
while continuing to produce valid App Attest assertions.

### 13.2 Open source and reproducible build

Source at `lib/pools/src/desktop/`. Reproducible build prerequisites:

- Pinned Swift toolchain version (`Package.swift` declares
  `swift-tools-version`; the build CI pins the exact Swift release).
- Pinned dependency versions in `Package.resolved`.
- Build inputs limited to the source tree plus the pinned toolchain.
- No build-time embedded timestamps, no random build-id stamps, no
  developer-machine paths in the binary.
- The build script normalizes `mtime` on archived resources, sets
  `SOURCE_DATE_EPOCH` to the commit timestamp, and strips any
  remaining non-determinism reported by `diffoscope`.

Any community member can run `swift build -c release` against the
tagged commit with the same toolchain and produce a byte-identical
binary as ours. The published transparency-log entry (§18) carries
that binary's SHA-256.

### 13.3 Code signing and notarization

The release binary is signed with Eloquent Analytics' Developer ID
Application certificate. Signing arguments:

```
codesign \
  --sign "Developer ID Application: Eloquent Analytics" \
  --options runtime \
  --entitlements EloquentPool.entitlements \
  --timestamp \
  --identifier com.eloquentanalytics.pool \
  EloquentPool.app
```

The bundled subprocess binaries (Ollama, optional MLX runner) are
signed with the same identity and **separate entitlements**
(§13.6) so the sandbox profile differs between the app shell and
the runtime.

After signing, the bundle is submitted to Apple's notary service.
The notarization ticket is stapled to the `.dmg`:

```
xcrun notarytool submit EloquentPool.dmg \
  --apple-id … --team-id … --password … --wait
xcrun stapler staple EloquentPool.dmg
```

A release that fails notarization is held; we do not ship around it.

### 13.4 Hardened Runtime configuration

Hardened Runtime is enabled on every binary in the bundle. The
entitlements that govern it (in `EloquentPool.entitlements`):

| Entitlement                                                | Value | Reason                                                              |
|------------------------------------------------------------|-------|---------------------------------------------------------------------|
| `com.apple.security.cs.disable-library-validation`         | false | Every dynamic library must be signed by us or by Apple.            |
| `com.apple.security.cs.allow-unsigned-executable-memory`   | false | No anonymous executable pages; the runtime cannot JIT relay code.   |
| `com.apple.security.cs.disable-executable-page-protection` | false | W^X enforced on all executable pages.                               |
| `com.apple.security.cs.allow-dyld-environment-variables`   | false | `DYLD_INSERT_LIBRARIES` cannot inject a relay shim.                 |
| `com.apple.security.cs.allow-jit`                          | false | App shell does not JIT. (Inference subprocess opts in separately.) |

Library validation is the load-bearing piece: an attacker who tries
to replace the inference subprocess binary with a network-relay
version fails the signature check at launch and the process refuses
to start.

### 13.5 App Sandbox entitlements (app shell)

The app shell runs inside the App Sandbox. Entitlements granted:

| Entitlement                                       | Reason                                                  |
|---------------------------------------------------|---------------------------------------------------------|
| `com.apple.security.app-sandbox`                  | Enable the sandbox.                                     |
| `com.apple.security.network.client`               | Outbound HTTPS to pool / complete / catalog / relays.   |
| `com.apple.security.application-groups`           | Shared container with the runtime subprocess for IPC.   |
| `com.apple.developer.devicecheck.appattest-environment` (production) | App Attest service access.                   |
| `com.apple.security.files.user-selected.read-write` | Lets the user place models in a custom directory.     |

The app shell does **not** request:

- `com.apple.security.network.server` (no inbound).
- `com.apple.security.device.audio-input` / `camera` / etc.
- `com.apple.security.print`.
- Any temporary-exception entitlement.

### 13.6 The inference runtime as an XPC Service — the load-bearing layer

The single most important piece of the verification stack. The
inference runtime is wrapped as an **XPC Service** bundle located at
`EloquentPool.app/Contents/XPCServices/EloquentPoolRuntime.xpc/`.
The XPC service is signed with its own entitlements
(`EloquentPoolRuntime.entitlements`) that **deliberately omit
network access**.

**Why XPC Service, not a plain `Process` spawn.** On macOS, a child
process spawned by the app shell **inherits the parent's sandbox
profile** — entitlements baked into the child's own code signature
do not install a fresher, stricter sandbox. A binary signed with
`com.apple.security.app-sandbox=true` but without
`com.apple.security.inherit` will trap in `_libsecinit_appsandbox`
and exit before doing any work. So the "spawn a sandboxed child
with separate entitlements" intuition does not work the way one
might expect.

The mechanism that does work is XPC Service. An XPC service bundle
is spawned by **launchd**, not by the app shell. Because launchd is
the effective parent, the service's own entitlements establish its
sandbox from scratch. The OS enforces the service's sandbox profile
at the kernel level (Sandbox.kext / MACF), and any syscall the
service makes is checked against its own profile, not the app
shell's.

**Runtime service entitlements:**

| Entitlement                                                 | Value      | Reason                                                                |
|-------------------------------------------------------------|------------|-----------------------------------------------------------------------|
| `com.apple.security.app-sandbox`                            | true       | Enable the sandbox under launchd's spawn (not inheritance).           |
| `com.apple.security.network.client`                         | **ABSENT** | Service cannot open outbound sockets at the kernel level.             |
| `com.apple.security.network.server`                         | **ABSENT** | Service cannot accept inbound sockets.                                |
| `com.apple.security.application-groups`                     | shared     | Read-only access to the weights directory only.                       |
| `com.apple.security.cs.allow-jit`                           | true       | Required for some inference runtimes' JIT codegen.                    |
| `com.apple.security.cs.allow-unsigned-executable-memory`    | false      | JIT pages still require code-signing semantics.                       |
| `com.apple.security.cs.disable-library-validation`          | false      | Bundled binaries must be signed by us.                                |

The service hosts the actual inference runtime (Ollama or MLX).
Because the runtime executes inside the XPC service's sandbox, and
because any subprocess the service itself spawns inherits the
service's sandbox (the inheritance direction we want), the
inference engine has no path to the network. **A `socket()` call
from anywhere inside this process tree fails at the kernel**, not
because the binary was checked, but because the sandbox profile
forbids the operation.

This is the strongest single guarantee in the stack. It is what
lets the pool trust that "this specialist is running locally" is
not "this specialist is relaying to a hosted API."

### 13.7 NSXPCConnection between app shell and runtime service

Communication between the app shell and the runtime service is
**NSXPCConnection** over a Mach port named for the service. The
connection exposes a single Objective-C protocol (declared in
`Sources/EloquentPool/RuntimeServiceProtocol.swift`) and method
calls are serialized via NSSecureCoding.

The app shell:

- Holds the NSXPCConnection lifecycle (`new` on first inference
  request, `invalidate` on app quit).
- Sends inference requests (prompt + model + parameters) via the
  remote proxy object.
- Receives inference responses via the reply block.

The runtime service:

- Spawns and supervises the bundled Ollama (or MLX) binary as its
  own child process. The child inherits the service's sandbox
  (no network).
- Routes requests to the bundled binary over its standard
  IPC (the Unix socket Ollama exposes locally to its parent).
- Returns responses to the app shell over the XPC connection.

NSXPCConnection is the only IPC the runtime service has with the
outside world. It cannot open a network socket, it cannot read
arbitrary files outside its container, and it cannot launch
arbitrary subprocesses — only the bundled, code-signature-pinned
inference binary.

### 13.8 Keychain access

Keychain entries use `kSecAttrAccessibleWhenUnlocked` — accessible
only when the Mac is unlocked. The polling daemon runs in the
user's login session; entries are not accessible across user
sessions, in the recovery environment, or before user login.

### 13.9 Network exposure

Outbound TLS, pinned hosts:

- `pools.eloquentanalytics.com` (pool API, OAuth, telemetry,
  appcast, catalog).
- `jobs.eloquentanalytics.com` (job board polling).
- One of the supported hosted-relay providers (when an enrollment
  uses that mode).
- The catalog's published `weightsURL` (CDN-served, when downloading
  new models).

No other outbound destinations are reachable from the app shell.
URL pinning lives in code and is part of what auditors verify.

The inference subprocess: zero outbound network. The catalog
download CDN is reached by the app shell, not the subprocess; the
shell verifies the SHA-256 before handing the file to the subprocess.

### 13.10 No privilege escalation

The app does not request admin privileges. No `sudo`, no kext, no
`SystemExtension`. No `LaunchDaemon` (which would run as root); the
app uses a `LaunchAgent` running as the user. First-run setup is
the user dragging the `.app` into `/Applications`; everything else
runs in the user's own permission space.

---

## 14. App Attest and per-completion attestation

Every completion the app posts to `complete` carries an attestation
envelope (§14.2) and an App Attest assertion (§14.3) signed by a
Secure Enclave key bound to this app on this device. The pool
verifies the assertion before crediting the earning.

The cryptographic shape mirrors what Apple Pay and high-stakes
banking apps use against transaction fraud. The shape is well-trodden
production technology; what is new here is the application to
per-inference verification.

### 14.1 First-launch enrollment

On the first successful completion (post-enrollment), the app:

1. Checks `DCAppAttestService.isSupported`. If false (unsupported
   device, unsupported macOS), proceeds without attestation and
   reports the limitation to the pool — the enrollment is flagged
   as "soft-verified" and lands in the lower-paying tier (§14.5).
2. Calls `DCAppAttestService.generateKey()`. The Secure Enclave
   generates an EC keypair; the private key never leaves the
   enclave; the app receives a `keyId`.
3. Fetches a fresh challenge from
   `POST /api/desktop/attestation/challenge` (the pool's
   challenge endpoint).
4. Calls `DCAppAttestService.attestKey(keyId, clientDataHash:
   SHA256(challenge))`. The result is an attestation object
   demonstrating that the genuine app on a genuine Apple device
   minted the key.
5. POSTs the attestation to
   `POST /api/desktop/attestation/register` along with the
   `keyId`. The pool verifies the attestation against Apple's
   public CA chain and stores the public key bound to this
   enrollment.
6. Persists `keyId` in Keychain (under
   `com.eloquentanalytics.pool.appattest`).

Re-installs reuse the existing Keychain entry where possible.
Reset-from-scratch is a privileged path that triggers re-attestation.

### 14.2 The assertion envelope

The envelope is the canonical structured data that the assertion
signs. It binds together every detail the pool needs to verify
truthfulness:

```
{
  "appVersion":      "1.0.3",
  "appBinaryHash":   "<SHA-256 of the running binary>",
  "runtimeKind":     "ollama" | "mlx" | "hosted_relay",
  "runtimeVersion":  "0.4.7",
  "runtimeBinaryHash": "<SHA-256>",
  "weightsHash":     "<SHA-256 from catalog>",
  "modelId":         "llama-3.3-70b-instruct-q4",
  "specialistHandle":"phil-actionitems",
  "jobId":           "<uuid>",
  "promptHash":      "<SHA-256 of canonical request JSON>",
  "outputHash":      "<SHA-256 of canonical response JSON>",
  "challengeNonce":  "<from job dispatch — replay protection>",
  "timestampMs":     1717977600000,
  "hardware":        <HardwareProfile, §16>
}
```

Canonicalization rule (RFC 8785 JCS-style): the envelope — and any
nested JSON hashed into it (`promptHash`, `outputHash`) — is re-emitted
to a single deterministic byte form that BOTH the Swift desktop app and
the Go CLI must produce identically. The same canonical bytes are hashed
on both ends so an auditor can replay the verification. The rules are:

- **Sorted keys.** Object members are emitted in ascending order of
  their UTF-16 code-unit key (lexicographic by Unicode code point for
  the ASCII key set used here); applied recursively to nested objects.
- **No whitespace.** No spaces, tabs, or newlines between tokens —
  `{"a":1,"b":2}`, never `{ "a": 1, "b": 2 }`.
- **UTF-8.** The canonical form is UTF-8 bytes; non-ASCII characters
  (e.g. `é`, `中`, emoji) are emitted literally, not `\uXXXX`-escaped.
- **No HTML escaping.** The characters `<`, `>`, and `&` are emitted
  **literally** — NOT as `<`, `>`, `&`. (This is the one
  place a naive `encoding/json` Marshal in Go diverges from Swift's
  `JSONEncoder`; the Go side must disable HTML escaping.)
- **No slash escaping.** `/` is emitted literally, never `\/`.
- **Minimal string escaping only.** Inside strings, only the mandatory
  JSON escapes are used: `\"`, `\\`, and the control-character escapes
  (`\n`, `\r`, `\t`, `\b`, `\f`, and `\u00XX` for other C0 controls).
- **Numbers verbatim.** Numeric tokens are carried through as written
  in the source JSON; integers are not reformatted as floats and large
  integers (e.g. `timestampMs`) keep full precision. (The Go side parses
  with `json.Number` to avoid float re-formatting drift.)

Worked example — the input `{"text":"a<b>c&d"}` canonicalizes to exactly
the bytes `{"text":"a<b>c&d"}` on both ends, and SHA-256 is computed over
those bytes. A cross-client contract test fixes representative
`{input, expectedCanonical}` vectors (including `<` `>` `&`, unicode, and
numbers) that both the Go and Swift test suites assert against, so the
two implementations cannot drift.

### 14.3 Generating an assertion

For each completion:

1. The app computes the envelope.
2. Computes `clientDataHash = SHA256(canonical envelope bytes)`.
3. Calls `DCAppAttestService.generateAssertion(keyId,
   clientDataHash)`. The Secure Enclave produces a signature over
   the hash; the result is an opaque blob.
4. POSTs to `POST /v1/jobs/{id}/result` with:
   - JSON body `{ "result": <OpenAI-shaped response> }` (field is `result`,
     not `response`; matches the jobs service contract §5.6).
   - `X-Eq-Attestation-Envelope` header: base64-encoded canonical
     envelope bytes.
   - `X-Eq-Attestation-Signature` header: base64-encoded App Attest
     assertion blob.
5. `complete` forwards the assertion + envelope to the pool
   service for verification before crediting the earning (§7.2 of
   `SPEC.md` is extended to depend on this).

### 14.4 Server-side verification

The pool service verifies:

- The assertion is well-formed and decodes against the stored
  public key for the enrollment.
- The `clientDataHash` in the assertion matches the SHA-256 of the
  posted envelope (no tampering after signing).
- The `appVersion` and `appBinaryHash` correspond to a release
  registered in the transparency log (§18).
- The `runtimeBinaryHash` matches the bundle the transparency log
  expects for that `appVersion`.
- The `weightsHash` matches the catalog entry for `modelId`.
- The `challengeNonce` was issued by the pool for this job within
  the replay window (default 60 seconds).
- The `hardware` profile is consistent with prior submissions from
  this enrollment (drift triggers a soft alert, not a rejection).

Any failure → the earning is **not credited** and the enrollment's
quality score is debited. Repeated failures suspend the enrollment.

### 14.5 The App Attest Risk Metric Service

Apple publishes per-app counts of keys generated per device. The
pool periodically polls this service for our app's risk metric.
Anomalies — a device generating an unusual number of keys, or many
devices reporting the same key — indicate cloning attacks. Affected
enrollments are flagged for operator review.

### 14.6 Failure modes and graceful degradation

- **App Attest unsupported on this device** (older macOS, virtual
  machine): the enrollment is flagged `soft-verified` and remains
  eligible only for the lower-paying tier.
- **Apple's attestation server temporarily unavailable**: the app
  retries with exponential backoff; in-flight completions are
  released rather than posted without assertion.
- **Assertion verification fails for an isolated completion**: the
  earning is not credited; quality score is debited; one-off
  failures do not suspend.
- **Persistent verification failures across multiple completions**:
  the enrollment is suspended and the participant is notified.

---

## 15. Model weight integrity

The pool's truthfulness depends on the participant actually running
the weights they say they are. The app enforces this with hash
verification at three points.

### 15.1 The catalog manifest

Every catalog entry (§7) carries `weightsSHA256` for each runtime
variant. The catalog manifest itself is signed by the pool's release
key; the app rejects unsigned or signature-mismatch manifests.

### 15.2 Download verification

When the app downloads weights:

1. Stream the response to a temporary file.
2. Compute SHA-256 incrementally during streaming.
3. On completion, compare to the catalog's `weightsSHA256`.
4. On mismatch, delete the temporary file and surface an error.
   The download is not retried automatically (the participant's
   network may be MITM'd; we do not silently re-try).
5. On match, atomically rename the temporary file into the weights
   directory and write a sibling `.sha256` manifest containing the
   verified hash + the catalog entry's `modelId` + a signed
   timestamp.

### 15.3 Load-time verification

Every time the inference runtime loads weights:

1. The app reads the sibling `.sha256` manifest.
2. Recomputes SHA-256 of the actual weights file.
3. If the computed hash does not match the manifest, the load is
   aborted and an integrity event is emitted to the pool.
4. If it matches, the weights are handed to the runtime over the
   shared application-group container.

A weights file whose hash drifts from its manifest indicates either
disk corruption or tampering. Either way, the file is moved to a
quarantine directory and the participant is prompted to re-download.

### 15.4 Mismatch handling

A mismatch is:

- Logged locally with full forensic detail.
- Reported to the pool as a `model.integrity_failure` event.
- The affected enrollment is paused until the participant
  re-downloads.
- If the mismatch repeats after re-download, the enrollment is
  suspended for operator review (a corrupted local disk is one
  thing; a persistent tampering attempt is another).

---

## 16. Hardware self-attestation

In addition to App Attest's "genuine app on genuine device", the
envelope includes a structured hardware profile that the pool uses
for sanity checking.

### 16.1 The profile snapshot

```
{
  "chip":              "Apple M3 Max",
  "chipFamily":        "M3",
  "totalRAMBytes":     68_719_476_736,
  "osVersion":         "macOS 26.0",
  "modelIdentifier":   "Mac15,9",
  "sipEnabled":        true,
  "bootArgsEmpty":     true,
  "softwareUpdateLevel": "current"
}
```

Each field is read from system APIs (`sysctlbyname`,
`csr_check`, `IORegistry`) at envelope construction time. None of
the fields rely on user-modifiable configuration; tampering requires
root-level access.

### 16.2 Tokens-per-second sanity check

The pool maintains an expected tokens-per-second range for each
(`modelId`, `chipFamily`) pair, derived from the catalog (§7.1).
The pool compares the envelope's `outputHash` (recoverable into
token count by the worker reporting it in metadata) and the
elapsed inference time against the expected range. Order-of-
magnitude discrepancies — a Llama 3.3 70B inference completing in
50ms on an M2 — indicate the work was not done by the claimed
runtime.

This catches relays trivially: a hosted provider's response is
many times faster than local inference for large models. The
envelope binds the timing to the assertion, so an attacker cannot
fake the duration without breaking the signature.

### 16.3 SIP and System Integrity

`sipEnabled == false` or `bootArgsEmpty == false` indicates the
user has disabled macOS security mitigations. Such an enrollment
is downgraded to soft-verified (lower-tier eligibility, §14.5) on
the principle that the platform attestation guarantees are weaker.
This is operator-tunable policy, not a hard reject — some
participants disable SIP for legitimate development reasons.

---

## 17. Periodic integrity probes

In addition to per-completion attestation, the app emits a
background integrity probe every 5 minutes (and on resume from
sleep). The probe:

1. Re-verifies the app's own code signature
   (`SecStaticCodeCheckValidity` against the running bundle).
2. Re-verifies the inference runtime's code signature.
3. Re-reads each loaded model's SHA-256 against its manifest.
4. Re-collects the hardware profile.
5. Hashes a deterministic "canary buffer" written to a known memory
   region at app startup, to detect a class of crude memory-tamper
   attacks.
6. Builds a probe envelope and signs an App Attest assertion over
   it.
7. Posts to `POST /v1/internal/integrity-probe` (or the equivalent
   pool endpoint).

Probe failures (signature breakage, hash drift, canary corruption)
emit a quality event and, for severe failures, suspend the
enrollment immediately. Probe success rate is part of the
quality-score computation.

The probe is async, non-blocking on the inference loop, and runs at
low priority. Its purpose is detection, not performance overhead.

---

## 18. Transparency log

Every release is logged in a public, append-only transparency log
published at `https://pools.eloquentanalytics.com/desktop/transparency-log/`.

### 18.1 Release log entry

```
{
  "version":            "1.0.3",
  "releaseTimestamp":   "2026-06-10T15:00:00Z",
  "sourceCommitSha":    "<git commit hash of the release tag>",
  "sourceCommitTag":    "v1.0.3",
  "binarySHA256":       "<reproducible-build hash of the .app bundle>",
  "dmgSHA256":          "<hash of the distributable .dmg>",
  "entitlementsSHA256": {
    "appShell":   "<hash of EloquentPool.entitlements>",
    "runtime":    "<hash of EloquentPoolRuntime.entitlements>"
  },
  "bundledRuntimes": [
    { "name": "ollama",  "version": "0.4.7", "binarySHA256": "..." }
  ],
  "appAttestKeyId":     "<public key fingerprint for this release's attestation chain>",
  "notarizationTicket": "<Apple notary UUID>"
}
```

The log is append-only and cryptographically chained (Merkle log,
RFC 9162-style). New entries reference the previous root hash; an
auditor can verify the log has not been rewritten.

### 18.2 Independent verification

Anyone can:

- Check out the source at the logged commit.
- Build with the pinned toolchain.
- Verify the resulting binary's SHA-256 matches the logged value.
- Verify the bundled runtime binaries match.
- Verify the entitlements match.

Apple Private Cloud Compute uses the same pattern at much larger
scale; this app borrows the discipline.

---

## 19. Build, sign, and distribute

The release process is a single CI workflow that produces a notarized,
transparency-logged build from a tagged commit.

### 19.1 Reproducible build

```
# CI runs on a clean image with the pinned Swift toolchain.
swift build -c release --arch arm64 --static-swift-stdlib
# Post-process the binary to strip non-determinism:
strip-nondeterminism EloquentPoolApp
# Bundle into a .app structure:
./scripts/bundle-app.sh
# Verify reproducibility against a second clean build:
./scripts/verify-reproducible.sh
```

The build is run on two independent CI environments
(`builder-primary` and `builder-secondary`) with the same pinned
inputs. Both binaries are hashed; if the hashes disagree, the
release is held and the non-determinism source is investigated.

### 19.2 Signing

```
codesign --sign "Developer ID Application: Eloquent Analytics" \
  --options runtime \
  --entitlements EloquentPool.entitlements \
  --timestamp \
  EloquentPool.app

# Inner binaries (Ollama, MLX runner) get their own entitlements:
codesign --sign "Developer ID Application: Eloquent Analytics" \
  --options runtime \
  --entitlements EloquentPoolRuntime.entitlements \
  --timestamp \
  EloquentPool.app/Contents/Resources/ollama
```

The signing identity is a Developer ID Application certificate
stored in the CI's HSM-backed keychain. Private key never leaves
the HSM.

### 19.3 Notarization

```
xcrun notarytool submit EloquentPool.dmg \
  --apple-id … --team-id … --password … --wait
xcrun stapler staple EloquentPool.dmg
```

Notarization is mandatory; a release that fails is held.

### 19.4 Transparency log emission

After notarization succeeds, the release pipeline:

1. Constructs the §18.1 log entry.
2. Appends to the on-disk Merkle log.
3. Publishes the updated log to the public endpoint.
4. Updates the Sparkle appcast.

Only after the log is published is the release available for
download.

---

## 20. Repository layout

The desktop app source lives at `lib/pools/src/desktop/` and is
structured **as if it were a standalone repository**. The intent is
that the directory can be lifted out wholesale and pushed to its own
public Git repo for build, sign, distribute. Until that lift happens,
it lives in the monorepo for convenience of co-development with the
pool service spec.

```
lib/pools/src/desktop/
├── README.md                       # Reads as a top-level project README.
├── LICENSE                         # MIT.
├── .gitignore                      # Swift / Xcode / macOS.
├── .swift-version                  # Pinned toolchain for reproducible builds.
├── Package.swift                   # Swift Package Manager manifest.
├── Package.resolved                # Pinned dependency versions (committed).
├── EloquentPool.entitlements       # App shell entitlements.
├── EloquentPoolRuntime.entitlements # XPC runtime service entitlements (no network).
├── Info.plist                      # App bundle Info.plist.
├── RuntimeService-Info.plist       # XPC service bundle Info.plist.
├── Sources/
│   ├── EloquentPool/               # Core library (testable, no UI).
│   │   ├── Attestation/
│   │   │   ├── AppAttestProvider.swift
│   │   │   ├── AssertionEnvelope.swift
│   │   │   └── IntegrityProbe.swift
│   │   ├── Runtime/
│   │   │   ├── RuntimeServiceProtocol.swift   # @objc NSXPC protocol
│   │   │   ├── RuntimeClient.swift            # App-shell side of the XPC link
│   │   │   ├── OllamaSupervisor.swift         # Lives INSIDE the XPC service
│   │   │   ├── WeightsVerifier.swift
│   │   │   ├── HardwareProfile.swift
│   │   │   └── ModelCatalog.swift
│   │   ├── Pool/
│   │   │   ├── PoolClient.swift
│   │   │   └── CompleteClient.swift
│   │   ├── Vault/
│   │   │   └── KeychainVault.swift
│   │   ├── Daemon/
│   │   │   ├── PollingDaemon.swift
│   │   │   └── Enrollment.swift
│   │   └── Logging/
│   │       └── Logger.swift
│   ├── EloquentPoolApp/            # SwiftUI app target.
│   │   ├── EloquentPoolApp.swift   # @main App declaration.
│   │   ├── AppCoordinator.swift
│   │   ├── MenuBar/
│   │   │   └── MenuBarView.swift
│   │   ├── MainWindow/
│   │   │   └── MainWindowView.swift
│   │   └── Setup/
│   │       └── SetupWizard.swift
│   └── EloquentPoolRuntimeService/ # XPC service executable.
│       ├── main.swift              # NSXPCListener entry point.
│       └── RuntimeServiceImpl.swift # Implements RuntimeServiceProtocol.
├── Tests/
│   └── EloquentPoolTests/
│       ├── AssertionEnvelopeTests.swift
│       ├── WeightsVerifierTests.swift
│       └── HardwareProfileTests.swift
└── scripts/
    ├── bundle-app.sh
    ├── verify-reproducible.sh
    └── release.sh
```

The XPC service is built as a separate executable target by SPM, then
post-processed into a `.xpc` bundle by `bundle-app.sh` (adds the bundle
structure, drops `RuntimeService-Info.plist` in, codesigns with
`EloquentPoolRuntime.entitlements`). The result is placed at
`EloquentPool.app/Contents/XPCServices/EloquentPoolRuntime.xpc/`.

The subtree must not import from the rest of the monorepo and must
build standalone with only `swift build` (no monorepo workspace
required).

---

## 21. Out of scope for v1

- Windows / Linux builds.
- Multi-identity per machine.
- Homelab orchestration over LAN.
- Sideloaded models.
- A built-in chat surface.

---

## 22. References

- `./SPEC.md` — pool service spec.
- `./web-human.md` — the human dashboard the app mirrors and links
  to.
- `lib/jobs/spec/SPEC.md` — the job board the polling daemon
  pulls from.
- `LEGAL_MODEL.md` (repo root) — the lane policy that drives the
  closed-frontier rejection in §8.
- [Ollama](https://github.com/ollama/ollama).
- [MLX](https://github.com/ml-explore/mlx).
- [Sparkle](https://sparkle-project.org/).
- [Apple — Establishing your app's integrity (App Attest)](https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity).
- [Apple — Hardened Runtime](https://developer.apple.com/documentation/security/hardened-runtime).
- [Apple Security Research — Private Cloud Compute](https://security.apple.com/blog/private-cloud-compute/).
- [RFC 9162 — Certificate Transparency 2.0 (Merkle log discipline)](https://datatracker.ietf.org/doc/html/rfc9162).
- [Reproducible Builds](https://reproducible-builds.org/).
