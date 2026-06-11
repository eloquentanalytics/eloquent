// Package cli wires the cobra command tree.
package cli

import (
	"fmt"

	"github.com/spf13/cobra"
)

// Version is set at build time via -ldflags "-X .../cli.Version=…".
var Version = "0.0.1-dev"

// NewRootCmd builds the top-level command. Subcommands hang off it.
func NewRootCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:           "eloquent-pool",
		Short:         "Eloquent Pool — Mac CLI",
		Long:          "Command-line client for the Eloquent Pool. Run inference, earn, cash out.",
		Version:       Version,
		SilenceErrors: true,
		SilenceUsage:  true,
	}

	cmd.AddCommand(
		newLoginCmd(),
		newLogoutCmd(),
		newWhoamiCmd(),
		newStatusCmd(),
		newServiceCmd(),
		newRunCmd(),
		newModelsCmd(),
		newRelaysCmd(),
		newEnrollCmd(),
		newEarningsCmd(),
		newLogsCmd(),
		newInferenceCmd(),
	)

	return cmd
}

// printableErr formats errors uniformly across commands.
func printableErr(err error) error {
	return fmt.Errorf("error: %w", err)
}
