package cli

import (
	"fmt"

	"github.com/eloquentanalytics/eloquent-pool/internal/config"
	"github.com/eloquentanalytics/eloquent-pool/internal/vault"
	"github.com/spf13/cobra"
)

func newLoginCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "login",
		Short: "Sign in to the Eloquent Pool",
		Long: `Opens your default browser for OAuth against pools.eloquentanalytics.com.
On success the session token is stored in your macOS Keychain.

In v0 the OAuth flow is a placeholder: the pool service is not yet
running. Use --offline-stub to populate a fake session for local
testing of subsequent commands.`,
		RunE: func(cmd *cobra.Command, args []string) error {
			offlineStub, _ := cmd.Flags().GetBool("offline-stub")
			if offlineStub {
				if err := vault.Set(vault.AccountOAuthSession, "stub-session-token"); err != nil {
					return printableErr(err)
				}
				if err := vault.Set(vault.AccountIdentity, "stub-identity-id"); err != nil {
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
				cfg.IdentityID = "stub-identity-id"
				cfg.Email = "stub@example.com"
				if err := config.Save(paths, cfg); err != nil {
					return printableErr(err)
				}
				fmt.Println("Stub session installed.")
				fmt.Println("identity_id: stub-identity-id")
				return nil
			}
			return printableErr(fmt.Errorf("OAuth flow not yet implemented; use --offline-stub for local dev"))
		},
	}
	cmd.Flags().Bool("offline-stub", false, "populate a fake session for local development without the pool service")
	return cmd
}

func newLogoutCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "logout",
		Short: "Clear the local session and credentials",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := vault.Delete(vault.AccountOAuthSession); err != nil {
				return printableErr(err)
			}
			if err := vault.Delete(vault.AccountIdentity); err != nil {
				return printableErr(err)
			}
			fmt.Println("Session cleared.")
			return nil
		},
	}
}

