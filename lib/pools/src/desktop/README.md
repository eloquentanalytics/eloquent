# Eloquent Pool — Desktop App

The macOS client for the Eloquent Pool — a marketplace for running
open-weights LLM inference on personal hardware and earning per
accepted token or task.

This app turns your Mac into a pool participant. It manages local
model downloads, runs inference inside a sandboxed subprocess that
cannot reach the network, signs every result with a hardware-backed
attestation, and posts results back to the pool to accrue earnings
you can cash out to a real-world payment account.

The app is **open source under the MIT license**. The trust model
is reproducible build plus signed-by-us-only attestation: anyone
can audit the source, anyone can reproduce the official binary
byte-for-byte, but only the binary signed with Eloquent's Apple
Developer ID can participate in the pool's earnings economy. Forks
welcome — for experimentation, local-only use, modifications you
prefer — but they will not earn.

The full specification lives at
[`../../spec/desktop-app.md`](../../spec/desktop-app.md). This
README is the build/run/contribute entry point. Read the spec first
if you want to understand *why* the app is shaped this way.

---

## What this app does

- **Signs you in** to your Eloquent Pool identity via OAuth.
- **Downloads open-weights models** from a curated catalog,
  verifies their SHA-256 against the manifest, and runs them via a
  sandboxed Ollama (or MLX) subprocess.
- **Optionally** routes work through your own paid hosted-provider
  account (OpenRouter, Together, Fireworks, Groq, Cerebras,
  DeepInfra). Credentials live in your macOS Keychain and are sent
  only to the relevant provider.
- **Polls** the Eloquent Complete job board for work bound to your
  registered specialists.
- **Runs inference** locally (or via hosted relay) and posts the
  result back, accompanied by a hardware-attested envelope
  proving "the genuine signed app on a genuine Apple device ran
  this specific model on this specific input and produced this
  specific output."
- **Tracks earnings** and lets you cash out to your linked
  payments-processor account.

## What this app does NOT do

- Talk to OpenAI, Anthropic, or Google directly. Closed-frontier
  vendor keys are rejected at the credential-paste step. See the
  pool legal model for why.
- Open inbound network ports. The app is a client, never a
  server.
- Request admin / root privileges. Everything runs in your user
  session.
- Let arbitrary GGUF / safetensors files run. The supported model
  surface is the curated catalog; sideloading is out of scope for
  v1.

## Security model — the short version

The full story is `../../spec/desktop-app.md` §13–§18. The short
version:

1. **The app is open source.** You can read every line.
2. **The official build is reproducible.** Given the tagged source
   commit and the pinned Swift toolchain, anyone can rebuild and
   verify the binary's SHA-256.
3. **Only the binary signed with Eloquent's Developer ID** gets a
   valid App Attest key from Apple. Forks can run; they cannot
   earn.
4. **Hardened Runtime + Library Validation** prevent injected
   dynamic libraries and unsigned executable memory.
5. **The inference subprocess runs in a separate sandbox with the
   `com.apple.security.network.client` entitlement absent.** The
   kernel blocks any outbound socket call from the runtime,
   regardless of what code runs inside it. This is the
   load-bearing guarantee: a specialist physically cannot relay
   to a hosted API because the process running the model cannot
   reach the internet.
6. **Every completion carries an App Attest assertion** signed by
   a Secure Enclave key bound to this app on this device. The
   pool verifies the assertion before crediting the earning.
7. **Model weights are SHA-256-verified** at download and at every
   load.
8. **A public transparency log** records every release's source
   commit, binary hash, entitlements hash, and bundled-dependency
   versions.

The threat we defend against is a participant who claims to run
model X but is actually relaying to a cheaper provider, pocketing
the spread. The stack above makes that attack uneconomical for all
but the most sophisticated adversaries.

## Requirements

- macOS 14 (Sonoma) or later.
- Apple silicon (M1 or later) — Intel Macs are not supported in
  v1 because the bundled inference runtimes are tuned for unified
  memory.
- 16 GB RAM minimum (catalog will only offer models that fit).
- ~50 GB free disk space per medium model.
- An Eloquent Pool identity (sign up at
  [pools.eloquentanalytics.com](https://pools.eloquentanalytics.com)).

## Building from source

```bash
swift build -c release
```

For a reproducible build matching an official release, use the
pinned toolchain version from `.swift-version` and follow
`scripts/verify-reproducible.sh`.

For development:

```bash
swift build
swift test
```

The `swift run EloquentPoolApp` path does not include the bundled
inference runtime (Ollama / MLX), the entitlements, or the
notarization. Use a debug build only for non-network development;
real verification requires the signed release build.

## Repository layout

```
lib/pools/src/desktop/
├── Package.swift                   Swift Package Manager manifest.
├── EloquentPool.entitlements       App shell entitlements.
├── EloquentPoolRuntime.entitlements Inference subprocess entitlements.
├── Info.plist                      Bundle Info.plist.
├── Sources/
│   ├── EloquentPool/               Core library (no UI, fully testable).
│   │   ├── Attestation/
│   │   ├── Runtime/
│   │   ├── Pool/
│   │   ├── Vault/
│   │   ├── Daemon/
│   │   └── Logging/
│   └── EloquentPoolApp/            SwiftUI app target.
│       ├── MenuBar/
│       ├── MainWindow/
│       └── Setup/
├── Tests/
│   └── EloquentPoolTests/
└── scripts/                        Build, sign, release, verify.
```

## Contributing

Bug reports and security findings are welcome. Open an issue on
the upstream repository (this directory will be lifted out to its
own public repo before public release).

Pull requests against the inference runtime, the App Attest flow,
the model integrity checker, or the network egress configuration
will receive especially careful review — those are the
load-bearing pieces of the verification stack.

## License

MIT. See `LICENSE`.
