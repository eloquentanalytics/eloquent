package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/eloquentanalytics/eloquent-pool/internal/config"
	"github.com/eloquentanalytics/eloquent-pool/internal/daemon"
	"github.com/eloquentanalytics/eloquent-pool/internal/launchd"
	"github.com/eloquentanalytics/eloquent-pool/internal/pool"
	"github.com/eloquentanalytics/eloquent-pool/internal/runtime"
	"github.com/eloquentanalytics/eloquent-pool/internal/vault"
	"github.com/spf13/cobra"
)

// ---------------------------------------------------------------------
// whoami
// ---------------------------------------------------------------------

func newWhoamiCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "whoami",
		Short: "Show the signed-in identity",
		RunE: func(cmd *cobra.Command, args []string) error {
			paths, err := config.Resolve()
			if err != nil {
				return printableErr(err)
			}
			cfg, err := config.Load(paths)
			if err != nil {
				return printableErr(err)
			}
			session, err := vault.Get(vault.AccountOAuthSession)
			if err != nil {
				if errors.Is(err, vault.ErrNotFound) {
					fmt.Println("Not signed in. Run `eloquent-pool login`.")
					return nil
				}
				return printableErr(err)
			}
			if cfg.IdentityID == "" {
				fmt.Println("Signed in but identity ID not cached. Run `eloquent-pool login` to refresh.")
				return nil
			}

			fmt.Printf("identity_id:    %s\n", cfg.IdentityID)
			fmt.Printf("email:          %s\n", cfg.Email)
			fmt.Printf("pool_url:       %s\n", cfg.PoolBaseURL)
			fmt.Printf("session:        %s\n", maskedToken(session))
			fmt.Printf("enrollments:    %d\n", len(cfg.Enrollments))

			// Best-effort live read of identity status. Failure here
			// is non-fatal — local state is still useful when the
			// server is unreachable.
			ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer cancel()
			ident, err := pool.New(cfg.PoolBaseURL).GetIdentity(ctx, session, cfg.IdentityID)
			if err == nil {
				fmt.Printf("kyc_status:     %s\n", ident.KYCStatus)
				fmt.Printf("payments:       %s\n", ident.PaymentsStatus)
			} else {
				fmt.Printf("kyc_status:     (server unreachable: %v)\n", err)
			}
			return nil
		},
	}
}

// ---------------------------------------------------------------------
// status
// ---------------------------------------------------------------------

func newStatusCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show balance, in-flight jobs, and service state",
		RunE: func(cmd *cobra.Command, args []string) error {
			paths, err := config.Resolve()
			if err != nil {
				return printableErr(err)
			}
			cfg, err := config.Load(paths)
			if err != nil {
				return printableErr(err)
			}

			serviceState, _ := launchd.Status(launchd.Label)
			fmt.Printf("service:        %s\n", serviceState)
			fmt.Printf("enrollments:    %d\n", len(cfg.Enrollments))

			session, _ := vault.Get(vault.AccountOAuthSession)
			if session == "" || cfg.IdentityID == "" {
				fmt.Println("balance:        (sign in to fetch)")
				return nil
			}
			ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer cancel()
			bal, err := pool.New(cfg.PoolBaseURL).GetBalance(ctx, session, cfg.IdentityID)
			if err != nil {
				fmt.Printf("balance:        (server unreachable: %v)\n", err)
				return nil
			}
			fmt.Printf("available:      %s\n", bal.AvailableDisplay)
			fmt.Printf("in_flight:      $%.2f\n", float64(bal.InFlightMills)/100_000)
			fmt.Printf("paid_to_date:   $%.2f\n", float64(bal.PaidToDateMills)/100_000)
			return nil
		},
	}
}

// ---------------------------------------------------------------------
// service (launchd management)
// ---------------------------------------------------------------------

func newServiceCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "service",
		Short: "Manage the LaunchAgent that auto-starts the daemon",
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "install",
			Short: "Install the LaunchAgent",
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				if err := paths.EnsureDirs(); err != nil {
					return printableErr(err)
				}
				selfPath, err := os.Executable()
				if err != nil {
					return printableErr(err)
				}
				selfPath, _ = filepath.Abs(selfPath)
				spec := launchd.PlistSpec{
					Label:            launchd.Label,
					ExecutablePath:   selfPath,
					StandardOutPath:  filepath.Join(paths.LogDir, "daemon.log"),
					StandardErrPath:  filepath.Join(paths.LogDir, "daemon.err.log"),
					WorkingDirectory: paths.ConfigDir,
				}
				if err := launchd.WritePlist(paths.LaunchAgentPlist, spec); err != nil {
					return printableErr(err)
				}
				if err := launchd.Load(paths.LaunchAgentPlist); err != nil {
					return printableErr(err)
				}
				fmt.Printf("Installed at %s\n", paths.LaunchAgentPlist)
				return nil
			},
		},
		&cobra.Command{
			Use:   "uninstall",
			Short: "Remove the LaunchAgent",
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				if err := launchd.Unload(paths.LaunchAgentPlist); err != nil {
					fmt.Fprintf(os.Stderr, "unload (continuing): %v\n", err)
				}
				if err := os.Remove(paths.LaunchAgentPlist); err != nil && !os.IsNotExist(err) {
					return printableErr(err)
				}
				fmt.Println("Uninstalled.")
				return nil
			},
		},
		&cobra.Command{
			Use:   "start",
			Short: "(Re)start the daemon",
			RunE: func(cmd *cobra.Command, args []string) error {
				if err := launchd.Kickstart(launchd.Label); err != nil {
					return printableErr(err)
				}
				fmt.Println("Started.")
				return nil
			},
		},
		&cobra.Command{
			Use:   "stop",
			Short: "Stop the daemon (leaves the LaunchAgent installed)",
			RunE: func(cmd *cobra.Command, args []string) error {
				out, err := exec.Command("/bin/launchctl", "kill", "SIGTERM",
					fmt.Sprintf("gui/%d/%s", os.Getuid(), launchd.Label)).CombinedOutput()
				if err != nil {
					return printableErr(fmt.Errorf("launchctl kill: %s: %w", string(out), err))
				}
				fmt.Println("Stopped.")
				return nil
			},
		},
	)
	return cmd
}

// ---------------------------------------------------------------------
// run — foreground polling daemon
// ---------------------------------------------------------------------

func newRunCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "run",
		Short: "Run the polling daemon in the foreground",
		Long: `Used by the LaunchAgent and for interactive debugging.
The daemon spawns one polling loop per active enrollment, dispatches
inference, builds the attestation envelope, and posts results.
Ctrl-C to exit; in-flight jobs are released cleanly.`,
		RunE: func(cmd *cobra.Command, args []string) error {
			paths, err := config.Resolve()
			if err != nil {
				return printableErr(err)
			}
			cfg, err := config.Load(paths)
			if err != nil {
				return printableErr(err)
			}

			logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
			d := daemon.New(logger, cfg.JobsURL, Version, "TODO-app-binary-hash", ollamaEndpoint())

			ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
			defer stop()

			started := 0
			for _, e := range cfg.Enrollments {
				key, err := vault.Get(vault.SpecialistKeyAccount(e.Handle))
				if err != nil {
					logger.Warn("specialist key missing; skipping",
						"enrollment", e.Handle, "err", err)
					continue
				}
				d.Start(ctx, e, key)
				started++
			}
			if started == 0 {
				logger.Info("no enrollments to run; idling. add one with `eloquent-pool enroll create`.")
			} else {
				logger.Info("polling daemon running", "enrollments", started)
			}

			<-ctx.Done()
			d.StopAll()
			logger.Info("daemon stopped")
			return nil
		},
	}
}

// ---------------------------------------------------------------------
// models
// ---------------------------------------------------------------------

func newModelsCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "models",
		Short: "Browse and install models from the curated catalog",
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "list",
			Short: "List catalog entries",
			RunE: func(cmd *cobra.Command, args []string) error {
				catalog := runtime.DefaultCatalog()
				fmt.Printf("%-32s  %-10s  %s\n", "ID", "RAM", "COMPETENCES")
				for _, e := range catalog {
					fmt.Printf("%-32s  %3dGB      %v\n", e.ID, e.RAMRequirement, e.Competences)
				}
				return nil
			},
		},
		&cobra.Command{
			Use:   "install <id>",
			Short: "Download and SHA-256 verify a model",
			Args:  cobra.ExactArgs(1),
			RunE: func(cmd *cobra.Command, args []string) error {
				return printableErr(fmt.Errorf("`models install` is a stub in v0; weights download wires up once the catalog endpoint ships"))
			},
		},
		&cobra.Command{
			Use:   "verify <id>",
			Short: "Re-verify a downloaded model's hash",
			Args:  cobra.ExactArgs(1),
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				id := args[0]
				weightsPath := filepath.Join(paths.ModelsDir, id+".bin")
				m, err := runtime.VerifyLoadTime(weightsPath)
				if err != nil {
					return printableErr(err)
				}
				fmt.Printf("model_id:   %s\nsha256:     %s\nverified:   %s\n", m.ModelID, m.SHA256, m.VerifiedAt)
				return nil
			},
		},
	)
	return cmd
}

// ---------------------------------------------------------------------
// relays
// ---------------------------------------------------------------------

func newRelaysCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "relays",
		Short: "Manage hosted-relay provider credentials",
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "add <provider>",
			Short: "Paste an API key for an open-weights inference provider",
			Args:  cobra.ExactArgs(1),
			RunE: func(cmd *cobra.Command, args []string) error {
				provider := args[0]
				if !isSupportedRelay(provider) {
					return printableErr(fmt.Errorf("unsupported provider %q (supported: openrouter, together, fireworks, groq, cerebras, deepinfra)", provider))
				}
				fmt.Print("API key (will be stored in Keychain): ")
				key, err := readSecretFromTTY()
				if err != nil {
					return printableErr(err)
				}
				if looksLikeClosedFrontierKey(key) {
					return printableErr(fmt.Errorf("that looks like a closed-frontier vendor key (OpenAI/Anthropic/Google); pool spec forbids those for relay work"))
				}
				if err := vault.Set(vault.RelayKeyAccount(provider), key); err != nil {
					return printableErr(err)
				}
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				cfg, err := config.Load(paths)
				if err != nil {
					return printableErr(err)
				}
				cfg.Relays = upsertRelay(cfg.Relays, config.RelaySlot{
					Provider:     provider,
					KeyPrefix:    safePrefix(key, 6),
					LastVerified: "",
				})
				if err := config.Save(paths, cfg); err != nil {
					return printableErr(err)
				}
				fmt.Printf("Stored %s key (%s…)\n", provider, safePrefix(key, 6))
				return nil
			},
		},
		&cobra.Command{
			Use:   "list",
			Short: "List configured relay providers",
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				cfg, err := config.Load(paths)
				if err != nil {
					return printableErr(err)
				}
				if len(cfg.Relays) == 0 {
					fmt.Println("No relay providers configured.")
					return nil
				}
				for _, r := range cfg.Relays {
					fmt.Printf("%-12s  %s…\n", r.Provider, r.KeyPrefix)
				}
				return nil
			},
		},
	)
	return cmd
}

// ---------------------------------------------------------------------
// enroll
// ---------------------------------------------------------------------

func newEnrollCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "enroll",
		Short: "Manage enrollments",
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "list",
			Short: "List your enrollments",
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				cfg, err := config.Load(paths)
				if err != nil {
					return printableErr(err)
				}
				if len(cfg.Enrollments) == 0 {
					fmt.Println("No enrollments yet. Create one with `eloquent-pool enroll create`.")
					return nil
				}
				fmt.Printf("%-24s  %-14s  %s\n", "HANDLE", "MODE", "MODEL/PROVIDER")
				for _, e := range cfg.Enrollments {
					target := e.ModelID
					if target == "" {
						target = e.RelayProvider
					}
					fmt.Printf("%-24s  %-14s  %s\n", e.Handle, e.Mode, target)
				}
				return nil
			},
		},
		&cobra.Command{
			Use:   "create",
			Short: "Create a new enrollment (server call stubbed in v0)",
			RunE: func(cmd *cobra.Command, args []string) error {
				return printableErr(fmt.Errorf("`enroll create` is a stub in v0; wires up once POST /api/identities/:id/enrollments ships"))
			},
		},
	)
	return cmd
}

// ---------------------------------------------------------------------
// earnings
// ---------------------------------------------------------------------

func newEarningsCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "earnings",
		Short: "View earnings and request cash-out",
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "show",
			Short: "Show recent earnings (stub in v0)",
			RunE: func(cmd *cobra.Command, args []string) error {
				return printableErr(fmt.Errorf("`earnings show` is a stub in v0; wires up once the pool earnings ledger ships"))
			},
		},
		&cobra.Command{
			Use:   "cashout",
			Short: "Open the web dashboard to confirm a cash-out",
			RunE: func(cmd *cobra.Command, args []string) error {
				paths, err := config.Resolve()
				if err != nil {
					return printableErr(err)
				}
				cfg, err := config.Load(paths)
				if err != nil {
					return printableErr(err)
				}
				url := cfg.PoolBaseURL + "/app/cashout"
				if err := exec.Command("/usr/bin/open", url).Start(); err != nil {
					return printableErr(err)
				}
				fmt.Printf("Opened %s\n", url)
				return nil
			},
		},
	)
	return cmd
}

// ---------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------

func newLogsCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "logs",
		Short: "Print the daemon log",
	}
	tail := cmd.Flags().Bool("tail", false, "follow log output")
	cmd.RunE = func(cmd *cobra.Command, args []string) error {
		paths, err := config.Resolve()
		if err != nil {
			return printableErr(err)
		}
		logPath := filepath.Join(paths.LogDir, "daemon.log")
		f, err := os.Open(logPath)
		if err != nil {
			if os.IsNotExist(err) {
				fmt.Fprintln(os.Stderr, "No log file yet.")
				return nil
			}
			return printableErr(err)
		}
		defer f.Close()
		if _, err := io.Copy(os.Stdout, f); err != nil {
			return printableErr(err)
		}
		if !*tail {
			return nil
		}
		// Naive tail: poll for new bytes every 250ms until interrupted.
		ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		for {
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(250 * time.Millisecond):
			}
			if _, err := io.Copy(os.Stdout, f); err != nil {
				return printableErr(err)
			}
		}
	}
	return cmd
}

// ---------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------

// ollamaEndpoint returns the configured Ollama endpoint. Honors the
// ELOQUENT_OLLAMA env var (e.g. a path to a Unix socket) and falls
// back to the stock TCP port — so a system-installed `ollama serve`
// is adopted transparently.
func ollamaEndpoint() string {
	if v := os.Getenv("ELOQUENT_OLLAMA"); v != "" {
		return v
	}
	return "127.0.0.1:11434"
}

func maskedToken(token string) string {
	if len(token) <= 8 {
		return "***"
	}
	return token[:4] + "…" + token[len(token)-4:]
}

func safePrefix(s string, n int) string {
	if len(s) < n {
		return s
	}
	return s[:n]
}

func isSupportedRelay(provider string) bool {
	switch provider {
	case "openrouter", "together", "fireworks", "groq", "cerebras", "deepinfra":
		return true
	}
	return false
}

func looksLikeClosedFrontierKey(key string) bool {
	// "AIza" is Google's API-key prefix (Gemini / Generative Language
	// API). Google is a closed-frontier vendor, so flag it like the
	// OpenAI/Anthropic shapes below; none of the open-weights relays use
	// this prefix.
	prefixes := []string{"sk-ant-", "sk-proj-", "sk-svcacct-", "AIza"}
	for _, p := range prefixes {
		if len(key) > len(p) && key[:len(p)] == p {
			return true
		}
	}
	// Bare "sk-" without -ant-/-proj- is typically OpenAI; together/
	// fireworks/groq use different prefixes ("tgp_", "fw_", "gsk_",
	// etc) so it's safe to flag bare "sk-".
	if len(key) > 3 && key[:3] == "sk-" {
		return true
	}
	return false
}

func upsertRelay(slots []config.RelaySlot, slot config.RelaySlot) []config.RelaySlot {
	for i, s := range slots {
		if s.Provider == slot.Provider {
			slots[i] = slot
			return slots
		}
	}
	return append(slots, slot)
}

// readSecretFromTTY reads one line from stdin without echo. Falls
// back to plain stdin read if /dev/tty is unavailable.
func readSecretFromTTY() (string, error) {
	// term.ReadPassword would be cleaner but pulls in a dep. For v0
	// we read from /dev/tty and disable echo via stty.
	stty := func(args ...string) error {
		c := exec.Command("/bin/stty", args...)
		c.Stdin = os.Stdin
		return c.Run()
	}
	if err := stty("-echo"); err != nil {
		return "", fmt.Errorf("disable echo: %w", err)
	}
	defer stty("echo")
	defer fmt.Println()
	var line string
	if _, err := fmt.Fscanln(os.Stdin, &line); err != nil {
		return "", err
	}
	return line, nil
}

// Avoid an unused-import warning if a build flavor strips one of
// these symbols.
var _ = http.NewRequest
var _ = json.NewEncoder
