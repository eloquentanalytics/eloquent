# Pool Mac CLI — v0 Specification

This document specifies the **v0 command-line client** for the Eloquent
Pool, whose working source lives at `lib/pools/src/mac-cli` (command
`eloquent-pool`, entry point `cmd/eloquent-pool`, packages under
`internal/`). It is a separate artifact from the signed desktop app
specified in [`desktop-app.md`](desktop-app.md): same wire contract and
the same canonical attestation envelope, but a terminal UI instead of a
menu bar, and a deliberately **downgraded** verification posture because
the CLI has no Apple Developer ID and therefore no App Attest.

This spec is written **from the existing working source**. Where the
code carries a stub, a TODO, or a placeholder, that fact is recorded
here — those gaps are contract-relevant (they change what the server can
trust) and must stay spec-visible until the source closes them.

The CLI is MIT-licensed (see `src/mac-cli/LICENSE`). Its own README is
`src/mac-cli/README.md`.

---

## 1. Relationship to the desktop app spec

The desktop spec (`desktop-app.md`) is the long-term target: a sandboxed
`.app`, an XPC-isolated Ollama with no network entitlement, and an
App Attest assertion over every completion. The v0 CLI ships the same
**polling daemon and wire shape** as that design, but trades away the
platform-enforced guarantees:

| Capability | Desktop app (target) | v0 CLI (this spec) |
|---|---|---|
| Per-completion signature | App Attest assertion from the Secure Enclave | **Empty placeholder** (no Secure Enclave key); flagged on the wire as `cli-v0` |
| Runtime network isolation | Kernel-enforced via App Sandbox + XPC (no network entitlement) | **Contractual only** — Ollama runs as an ordinary child process; egress is restricted by env-sanitizing and an outbound allowlist, not the kernel |
| Ollama transport | Private Ollama on a **Unix domain socket only**, never TCP (`desktop-app.md` §3.1) | **TCP adoption of the system Ollama** by default (`127.0.0.1:11434`) — see §6, this DIVERGES from the desktop spec |
| Weights hash | SHA-256 from the signed catalog | Verified when a manifest is present, else an **`unverified` fallback** (§7) |
| Verification tier | Full | Downgraded / soft tier (§4) |

The envelope JSON shape, field order, and canonicalization rule are
identical to `desktop-app.md` §14.2 so that server-side verification
treats both clients with one code path and the signing layer can be
swapped in later without a wire change.

---

## 2. Command set

The command tree is wired in `internal/cli/root.go`. Every command
resolves on-disk paths via `internal/config` (overridable with
`ELOQUENT_POOL_HOME` for tests) and reads credentials from the macOS
Keychain via `internal/vault` (service namespace
`com.eloquentanalytics.pool`).

The implemented top-level commands are: `login`, `logout`, `whoami`,
`status`, `service`, `run`, `models`, `relays`, `enroll`, `earnings`,
`logs`, `inference`.

### 2.1 `login` / `logout`

`login` (`internal/cli/login.go`) is specified to open the system
browser for OAuth against `pools.eloquentanalytics.com` and persist the
returned session token in the Keychain. **In v0 the OAuth flow is not
implemented**: without `--offline-stub` the command returns
`OAuth flow not yet implemented; use --offline-stub for local dev`.

- `--offline-stub` writes a fake session (`stub-session-token`) and a
  fake identity (`stub-identity-id`, `stub@example.com`) into the
  Keychain and `config.json` so the rest of the surface can be exercised
  without a live pool service.

`logout` deletes the OAuth session and the cached identity id from the
Keychain (`vault.AccountOAuthSession`, `vault.AccountIdentity`).

### 2.2 `whoami`

Prints the cached identity id, email, pool URL, a masked session token,
and the enrollment count. Then does a **best-effort** live read of the
identity record (`GET /api/identities/:id` via `internal/pool`) with a
5 s timeout to show `kyc_status` and `payments status`. A server failure
here is non-fatal — the locally cached state is still printed.

### 2.3 `status`

Prints the launchd service state (`running` / `stopped`), the enrollment
count, and — when signed in — the balance read from
`GET /api/identities/:id/balance`: `available` (display string),
`in_flight`, and `paid_to_date` (derived from `*_mills` fields). Server
unreachability degrades gracefully to a `(server unreachable)` line.

### 2.4 `service` (launchd management)

Manages the LaunchAgent (`internal/launchd`,
label `com.eloquentanalytics.pool`) that auto-starts the polling daemon
at login. Subcommands:

- `install` — render and write the plist to
  `~/Library/LaunchAgents/com.eloquentanalytics.pool.plist`, then
  `launchctl load -w`. The plist runs `<self> run` with
  `RunAtLoad=true`, `KeepAlive` on crash (not on clean exit),
  `ProcessType=Background`, and sets `ELOQUENT_POOL_LAUNCHED_BY_AGENT=1`.
  Stdout/stderr go to `daemon.log` / `daemon.err.log`.
- `uninstall` — `launchctl unload -w` (best-effort) then remove the
  plist.
- `start` — `launchctl kickstart -k gui/<uid>/<label>` to (re)start now.
- `stop` — `launchctl kill SIGTERM gui/<uid>/<label>`, leaving the
  LaunchAgent installed.

### 2.5 `run` (foreground daemon)

Runs the polling daemon in the foreground (used by the LaunchAgent and
for debugging). It loads the config, constructs a `daemon.Daemon`
(`internal/daemon`) pointed at `cfg.JobsURL` and the resolved Ollama
endpoint (§6), and starts one polling loop per enrollment whose
specialist API key is present in the Keychain. Enrollments missing their
key are skipped with a warning. Ctrl-C / SIGTERM stops all loops
cleanly; in-flight jobs are released. Loop shape (`internal/daemon`):
long-poll `POST /v1/jobs/next` (30 s wait) → dispatch inference →
heartbeat every 15 s → deliver result or release on error → exponential
backoff capped at 60 s.

### 2.6 `models`

Browse and verify the curated catalog (`internal/runtime/catalog.go`).

- `list` — print the **vendored default catalog**. v0 ships a small
  built-in catalog for local development; the entries carry **placeholder
  all-zero `WeightsSHA256` hashes explicitly marked "DO NOT use in
  production"**, and the real signed catalog endpoint
  (`/api/desktop/catalog`) is **not yet fetched or signature-verified
  (TODO in source)**.
- `install <id>` — **stub in v0**: returns `models install is a stub in
  v0; weights download wires up once the catalog endpoint ships`.
- `verify <id>` — re-hash a downloaded model against its sibling
  `.sha256` manifest (`runtime.VerifyLoadTime`) and print
  `model_id` / `sha256` / `verified` on success.

### 2.7 `relays`

Manage hosted-relay provider credentials (`internal/cli/commands.go`).

- `add <provider>` — accepted providers are **`openrouter`, `together`,
  `fireworks`, `groq`, `cerebras`, `deepinfra`** (open-weights only).
  Reads the API key from the TTY with echo disabled and stores it in the
  Keychain (`relay.api_key.<provider>`). A heuristic **rejects
  closed-frontier vendor keys** (anything beginning `sk-ant-`,
  `sk-proj-`, `sk-svcacct-`, or a bare `sk-` — typically
  OpenAI/Anthropic/Google) with an error, because the pool's legal model
  forbids relaying closed-frontier models. A non-sensitive `RelaySlot`
  (provider + key prefix) is recorded in `config.json`.
- `list` — list configured relay providers by prefix.

### 2.8 `enroll`

Manage enrollments (`internal/cli/commands.go`).

- `list` — print local enrollments (`handle`, `mode`, model/provider)
  from `config.json`.
- `create` — **stub in v0**: returns `enroll create is a stub in v0;
  wires up once POST /api/identities/:id/enrollments ships`.

### 2.9 `earnings`

- `show` — **stub in v0**: returns `earnings show is a stub in v0; wires
  up once the pool earnings ledger ships`.
- `cashout` — opens the web dashboard (`/app/cashout`) via
  `/usr/bin/open`. Cash-out is intentionally a web-only,
  sensitive-action ceremony (`web-human.md`); the CLI only launches it.

### 2.10 `logs`

Print the daemon log at
`~/Library/Logs/EloquentPool/daemon.log`. With `--tail`, follow the file
by polling for new bytes every 250 ms until interrupted. Missing log
file is reported on stderr without error.

### 2.11 `inference`

Probe and smoke-test the local Ollama instance directly (no pool
involvement), used to validate Ollama + model + transport before turning
on the daemon (`internal/cli/inference.go`):

- `health` — `GET /api/version` against the resolved Ollama endpoint;
  prints the endpoint and Ollama version.
- `list` — `GET /api/tags`; prints the locally pulled model names.
- `test <model>` — probe health (5 s), then POST an OpenAI-shaped
  `/v1/chat/completions` request (`--prompt` overrides the default,
  `stream:false`, up to a 5-minute timeout) and pretty-print the
  response body — the same body the daemon would forward to the pool.

---

## 3. The `cli-v0` wire header

When the daemon delivers a completed job, `internal/jobs/client.go`
`DeliverResult` posts to `POST /v1/jobs/{id}/result` on the jobs job
board with these attestation headers:

- `X-Eq-Attestation-Envelope` — base64 of the canonical envelope bytes
  (§5).
- **`X-Eq-Attestation-Kind: cli-v0`** — the literal marker that tells
  the server-side verifier this submission came from the CLI and must be
  routed through the **lower / soft verification tier** (§4). This is the
  load-bearing wire signal of the whole downgrade.
- `X-Eq-Attestation-Signature` — base64 of the **empty signature
  placeholder**. The desktop app would put an App Attest assertion here;
  the CLI has none, so it sends an empty blob.

The result body field is `result` (not `response`). The source notes
this deliberately matches the production jobs route schema rather than
the older `SPEC.md` draft — "the code wins for the wire".

The job-board client also sends `Authorization: Bearer <specialist API
key>` and `X-Eq-Long-Poll-Seconds` on `next`, and supports
`heartbeat` and `release`.

---

## 4. Attestation downgrade tier

The v0 CLI is, by construction, a **downgraded attestation client**. It
has no App Attest, so it cannot prove "genuine app on genuine device".
Instead of refusing to participate, it self-identifies as a soft-tier
client and the server compensates with the non-Enclave signals it does
carry:

- **It sends no Secure-Enclave signature** — the
  `X-Eq-Attestation-Signature` header is an empty placeholder (§3).
- **It tags every submission `X-Eq-Attestation-Kind: cli-v0`** so the
  server routes it to the lower-paying / soft-verified tier — the same
  tier `desktop-app.md` §14.6 assigns to devices where App Attest is
  unsupported.
- **Truthfulness rests on the remaining signals**: server-issued
  challenge nonce (replay protection), prompt/output content hashing,
  hardware self-attestation (§5), model-weight hashing where a manifest
  exists (§7), and **hold-back vesting** of earnings (§8).

This downgrade is not a bug to be hidden; it is the v0 contract. A pool
operator reading a `cli-v0` submission must treat it as soft-verified.

---

## 5. The attestation envelope and hardware self-attestation

`internal/attestation/envelope.go` builds the per-completion `Envelope`
and a **canonical-JSON SHA-256** function. The envelope is identical in
shape and field order to `desktop-app.md` §14.2. Canonicalization re-emits
the JSON with **sorted keys and no whitespace** so both ends hash the
same bytes; the same function hashes the request and response bodies to
produce `promptHash` / `outputHash`.

Envelope fields (`buildEnvelope` in `internal/daemon/daemon.go`):

| Field | v0 value |
|---|---|
| `appVersion` | build-stamped `cli.Version` (default `0.0.1-dev`) |
| `appBinaryHash` | **`"TODO-app-binary-hash"` stub** (passed as `AppHash`; §9) |
| `runtimeKind` | `ollama` |
| `runtimeVersion` | `"0.0.1-cli-v0"` |
| `runtimeBinaryHash` | **`"TODO"` stub** (§9) |
| `weightsHash` | catalog/manifest SHA-256, else **`"unverified"`** (§7) |
| `modelId` | the enrollment's configured model |
| `specialistHandle` | the enrollment handle |
| `jobId` | the job id |
| `promptHash` / `outputHash` | canonical-JSON SHA-256 of request / response |
| `challengeNonce` | the job's server-issued `attestation_nonce` |
| `timestampMs` | wall-clock ms |
| `hardware` | live `HardwareProfile` (below) |

`internal/attestation/hardware.go` reads a live `HardwareProfile`
(identical field names to the Swift `HardwareProfile`, so the server
treats both clients alike): `chip` and parsed `chipFamily` (e.g.
`M3`), `totalRAMBytes`, `osVersion`, `modelIdentifier`, `sipEnabled`
(via `csrutil status`), and `bootArgsEmpty` (via `nvram boot-args`).
When a probe shells out and fails, the security fields fail **closed**
(`sipEnabled=true`, `bootArgsEmpty=true` assumed).

---

## 6. TCP adoption of the system Ollama (divergence from the desktop spec)

The desktop spec (`desktop-app.md` §3.1, §13.6) is categorical: the app
supervises a **private** Ollama bound to a **Unix domain socket inside
the app's container, never to a TCP port**, launched with no network
entitlement so a `socket()` call to the outside cannot succeed.

**The v0 CLI diverges from that requirement.** By default it adopts the
**system-installed Ollama over TCP** at `127.0.0.1:11434`
(`ollamaEndpoint()` in `internal/cli/commands.go`;
`OllamaSupervisor.EnsureRunning` and `NewOllamaClient` in
`internal/runtime`):

- The endpoint resolver honors `ELOQUENT_OLLAMA` (which **may** be a Unix
  socket path) but **falls back to the stock TCP port** when it is unset,
  so an existing `ollama serve` is adopted transparently and without
  configuration.
- `OllamaClient` dials either a Unix socket (path beginning `/` or `~`)
  or a `host:port` TCP target through a custom transport. For TCP it
  sets the `Host` header to match the bound address because Ollama 0.30+
  enforces strict origin checks.
- When the supervisor *does* spawn its own Ollama (Unix-socket path
  only), it binds `OLLAMA_HOST=unix://<socket>`, points
  `OLLAMA_MODELS` at the weights dir, and **strips proxy env vars**
  (`HTTP_PROXY` and friends) as defense in depth.

This is a real weakening of the isolation guarantee: in TCP-adoption mode
the CLI does **not** control how Ollama is bound, cannot guarantee
no-network at the kernel, and shares the instance with whatever else is
talking to `:11434`. The closed-frontier prohibition is therefore
**contractual and allowlist-based, not sandbox-enforced**, in this mode.
A pool operator and an auditor must account for this when trusting a
`cli-v0` submission.

Inference dispatch itself (`daemon.dispatchSelfHosted`) rewrites the job
request's `model` field to the enrollment's configured `ModelID` — a
caller cannot override which model a participant serves — and forwards
the OpenAI-shaped body to Ollama's `/v1/chat/completions`, returning the
body unchanged for delivery.

---

## 7. `weightsHash` unverified fallback

Model-weight integrity is the basis for trusting that a participant ran
the weights it claims (`runtime/weights.go`: `VerifyLoadTime` re-reads a
sibling `.sha256` manifest and re-hashes the file, failing on drift).

In v0 the catalog and weight-management story is not finished, so a
SHA-256 manifest is **often absent on disk**. `daemon.processJob`
therefore:

1. Starts `weightsHash = "unverified"`.
2. Only when the enrollment has a `WeightsPath` **and**
   `runtime.VerifyLoadTime` succeeds does it replace that with the real
   SHA-256.
3. On verify failure it **logs a warning and continues unverified** — it
   does not refuse the job.

The literal string **`"unverified"`** therefore appears in the envelope's
`weightsHash` for any enrollment without an on-disk manifest. This is a
contract signal: the server must treat an `unverified` `weightsHash` as
the soft / downgrade tier (it cannot confirm the weights match the
catalog entry). This is a deliberate v0 relaxation of the
`desktop-app.md` §14.4 rule that `weightsHash` must match the catalog
entry for `modelId`.

---

## 8. Hold-back vesting of earnings

New-enrollment earnings are subject to **hold-back vesting**: a portion
of accrued earnings is withheld and vests over time rather than becoming
immediately cashable. This is one of the truthfulness levers the pool
leans on more heavily for the soft-verified CLI, since it lacks App
Attest.

In v0 vesting is **enforced server-side**; the CLI's role is to
**surface** it. The balance read (`internal/pool` `Balance`) exposes
`available_mills` / `available_display` (cashable now) distinct from
`earnings_to_date_mills` and `paid_to_date_mills`, and a
`min_cashout_mills` floor — so the held-back, not-yet-vested portion is
visible as the gap between earnings-to-date and available. `status`
prints these. `earnings show` (the richer ledger view) is a v0 stub.

---

## 9. Stubbed / TODO verification paths (must close before "full" tier)

These are present in the working source as placeholders and are recorded
here because each one is a hole in what the server can verify:

- **`appBinaryHash`** — the daemon is constructed with
  `"TODO-app-binary-hash"` (`internal/cli/commands.go`, passed to
  `daemon.New` and into every envelope). The CLI does not yet hash its
  own running binary, so the envelope cannot prove which build produced a
  result.
- **`runtimeBinaryHash`** — hard-coded `"TODO"` in `buildEnvelope`. The
  Ollama binary the result came from is not hashed.
- **Per-completion signature** — empty placeholder; no App Attest (§3,
  §4).
- **Catalog signature** — the vendored default catalog is unsigned and
  the production catalog endpoint's signature is not yet verified
  (`runtime/catalog.go` TODO); catalog `WeightsSHA256` values are
  all-zero placeholders.
- **OAuth** — `login` is unimplemented outside `--offline-stub`.
- **`enroll create`, `models install`, `earnings show`** — server-call
  stubs.
- **`hosted_relay` dispatch** — not implemented in the daemon
  (`hosted_relay dispatch not implemented in v0`); only relay *credential
  storage* exists.

When the CLI gains a Developer ID and App Attest, these stubs and the
TCP-adoption divergence (§6) are what graduate it from the soft tier to
the desktop spec's full tier.

---

## 10. On-disk state and credentials

Resolved by `internal/config/paths.go` (override root with
`ELOQUENT_POOL_HOME`):

| Path | Contents |
|---|---|
| `~/Library/Application Support/EloquentPool/config.json` | Non-sensitive state: identity id, email, enrollments, relay slots, pool/jobs URLs. Written atomically, `0600`. |
| `~/Library/Application Support/EloquentPool/models/` | Downloaded weights + sibling `.sha256` manifests. |
| `~/Library/Logs/EloquentPool/daemon.log` | Daemon log (`logs` reads this). |
| `~/Library/LaunchAgents/com.eloquentanalytics.pool.plist` | The LaunchAgent. |
| Keychain (`com.eloquentanalytics.pool`) | OAuth session, per-enrollment specialist API keys, relay vendor keys. |

Config defaults: `pool_base_url = https://pools.eloquentanalytics.com`,
`jobs_base_url = https://jobs.eloquentanalytics.com` (overridable via
`ELOQUENT_POOL_URL`). For backward compatibility, a legacy
`complete_base_url` key written by pre-rename builds is folded into
`jobs_base_url` on load and dropped on the next save (see
`lib/jobs/spec/RENAME.md` §7).

---

## 11. References

- [`desktop-app.md`](desktop-app.md) — the signed desktop app this CLI
  is the v0 stand-in for. §3.1 (Unix-socket-only Ollama, which §6 here
  diverges from), §14.2 (the shared envelope), §14.6 (the soft-verified
  tier this client lands in).
- [`SPEC.md`](SPEC.md) — the pool service the CLI talks to (§12 points
  here).
- `lib/jobs/spec/SPEC.md` — the job board the daemon polls
  (`/v1/jobs/next`, `/result`, `/heartbeat`, `/release`).
- `src/mac-cli/README.md` — the user-facing CLI README.
