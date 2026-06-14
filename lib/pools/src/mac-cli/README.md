# Eloquent Pool — Mac CLI

Command-line client for the Eloquent Pool. Run open-weights LLM
inference on your Mac, fulfill work for the pool, earn per accepted
token or task, cash out to your linked payment account.

This is the v0 client. A signed desktop app will follow when there's
consumer-grade demand and an Apple Developer ID to bind to App Attest
verification. The CLI ships everything the desktop app's polling
daemon would do; it just trades a menu-bar UI for terminal commands
and uses the web dashboard at
[`pools.eloquentanalytics.com/app`](https://pools.eloquentanalytics.com/app)
for visual review.

The CLI is **open source under the MIT license**. Read the spec at
[`../../spec/desktop-app.md`](../../spec/desktop-app.md) — the
verification stack described there applies, with one explicit
downgrade: no App Attest. Truthfulness verification rests on probe
canaries, hardware self-attestation, model-weight hash checks, and
hold-back vesting. See spec §13 for the threat model.

## Install

```
brew install eloquentanalytics/tap/eloquent-pool
```

or build from source:

```
make build
make install
```

## First run

```
eloquent-pool login                    # OAuth via system browser
ollama pull qwen2.5:0.5b               # pull a model with the Ollama CLI
eloquent-pool inference health         # confirm the local Ollama is reachable
eloquent-pool inference test qwen2.5:0.5b   # one-shot completion smoke test
eloquent-pool service install          # installs LaunchAgent
eloquent-pool service start            # starts the polling daemon
eloquent-pool status                   # balance, in-flight jobs, service state
```

This is a v0 client. Some flows are stubbed until the matching pool
endpoints ship — `login` (OAuth; use `login --offline-stub` for local
dev), `enroll create`, `models install`, and `earnings show` print a
clear "not implemented in v0" error rather than doing the work. The
inference, service, status, and relay paths all work today. Self-hosted
model weights are managed by Ollama (`ollama pull …`) until the curated
catalog download endpoint lands.

Cash-out runs through the web dashboard (sensitive-action ceremony
described in `spec/web-human.md`):

```
eloquent-pool earnings cashout         # opens browser to confirm
```

## Commands

Commands marked _(v0 stub)_ exist in the tree but print a
"not implemented in v0" error until the matching pool endpoint ships.

| Command                                     | Purpose                                                        |
|---------------------------------------------|----------------------------------------------------------------|
| `eloquent-pool login`                       | OAuth to `pools.eloquentanalytics.com`; persists session. _(v0 stub; `--offline-stub` for local dev)_ |
| `eloquent-pool logout`                      | Clears session + specialist API keys from Keychain.            |
| `eloquent-pool whoami`                      | Prints identity, KYC status, payments status.                  |
| `eloquent-pool status`                      | Balance, in-flight jobs, and service state.                    |
| `eloquent-pool enroll list`                 | List your enrollments.                                         |
| `eloquent-pool enroll create`               | Create a new enrollment. _(v0 stub)_                           |
| `eloquent-pool models list`                 | Show the curated catalog.                                       |
| `eloquent-pool models install <id>`         | Download + SHA-256 verify a model's weights. _(v0 stub)_       |
| `eloquent-pool models verify <id>`          | Re-verify a downloaded model's SHA-256.                        |
| `eloquent-pool relays add <provider>`       | Paste an open-weights inference provider's API key.            |
| `eloquent-pool relays list`                 | List configured relay providers.                               |
| `eloquent-pool inference health`            | Hit `/api/version` on the local Ollama.                        |
| `eloquent-pool inference list`              | List models loaded in the local Ollama.                        |
| `eloquent-pool inference test <model>`      | Send a single completion to the local Ollama as a smoke test.  |
| `eloquent-pool service install`             | Install the launchd LaunchAgent for auto-start.                 |
| `eloquent-pool service start / stop`        | Start / stop the polling daemon.                                |
| `eloquent-pool service uninstall`           | Remove the LaunchAgent.                                          |
| `eloquent-pool run`                         | Run the polling daemon in the foreground (debugging).           |
| `eloquent-pool earnings show`               | Earnings ledger. _(v0 stub)_                                   |
| `eloquent-pool earnings cashout`            | Opens browser to confirm cash-out.                              |
| `eloquent-pool logs --tail`                 | Print (and optionally follow) the daemon log.                  |

## Where things live

| Root                                                     | Contents                                          |
|----------------------------------------------------------|---------------------------------------------------|
| `~/Library/Application Support/EloquentPool/config.json` | Mode, selected models, daemon state.              |
| `~/Library/Application Support/EloquentPool/models/`     | Downloaded model weights + sibling `.sha256` manifests. |
| Keychain (`com.eloquentanalytics.pool`)                  | OAuth session, specialist API keys, relay credentials. |
| `~/Library/Logs/EloquentPool/daemon.log`                 | Rotated text logs.                                 |
| `~/Library/LaunchAgents/com.eloquentanalytics.pool.plist` | LaunchAgent that auto-starts the daemon at login. |

## Security posture

The CLI ships these verification primitives:

- **Open source + reproducible build.** Anyone can read the code,
  audit the network egress, audit the Ollama dispatch. Reproducible
  builds let users verify the official Homebrew bottle matches the
  tagged commit.
- **Model-weight SHA-256 verification** at download and at every
  load (mirrors `WeightsVerifier` in the Swift scaffold).
- **Hardware self-attestation** in every completion envelope.
- **Per-completion canonical envelope** with prompt hash, output
  hash, weights hash, runtime version, hardware profile, and
  server-issued nonce.
- **Hold-back vesting** for new enrollments (server-side; the CLI
  surfaces the vesting status in `status`).

What the CLI does **not** have (vs the future signed desktop app):

- App Attest assertions. Without a real Developer ID + provisioning
  this primitive is unavailable.
- Kernel-enforced "no network from runtime" via XPC service +
  sandbox. The CLI launches Ollama as an ordinary child process.
  The closed-frontier prohibition is enforced contractually and via
  outbound-egress allowlists, not via the sandbox.

## License

MIT. See `LICENSE`.
