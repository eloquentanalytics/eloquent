// Package config owns the on-disk locations the CLI reads and writes.
// Every path is computed from environment variables with documented
// defaults so test runs can redirect them without touching the user's
// real Application Support directory.
package config

import (
	"os"
	"path/filepath"
)

// Paths is the resolved on-disk layout for a single CLI invocation.
type Paths struct {
	// ConfigDir holds non-sensitive state: mode, picked models,
	// daemon settings, last-seen catalog version.
	ConfigDir string
	// ConfigFile is ConfigDir/config.json.
	ConfigFile string
	// ModelsDir holds downloaded weights and their .sha256 manifests.
	ModelsDir string
	// LogDir holds the rotated daemon log.
	LogDir string
	// LaunchAgentsDir is where the launchd plist lives.
	LaunchAgentsDir string
	// LaunchAgentPlist is the absolute path of our LaunchAgent.
	LaunchAgentPlist string
}

// Resolve returns the canonical paths for the current user. Honors
// ELOQUENT_POOL_HOME (an override for testing) and falls back to the
// standard macOS Application Support layout.
func Resolve() (Paths, error) {
	home := os.Getenv("ELOQUENT_POOL_HOME")
	if home == "" {
		userHome, err := os.UserHomeDir()
		if err != nil {
			return Paths{}, err
		}
		home = userHome
	}

	configDir := filepath.Join(home, "Library", "Application Support", "EloquentPool")
	logDir := filepath.Join(home, "Library", "Logs", "EloquentPool")
	laDir := filepath.Join(home, "Library", "LaunchAgents")

	return Paths{
		ConfigDir:        configDir,
		ConfigFile:       filepath.Join(configDir, "config.json"),
		ModelsDir:        filepath.Join(configDir, "models"),
		LogDir:           logDir,
		LaunchAgentsDir:  laDir,
		LaunchAgentPlist: filepath.Join(laDir, "com.eloquentanalytics.pool.plist"),
	}, nil
}

// EnsureDirs creates the on-disk layout if any pieces are missing.
// Idempotent.
func (p Paths) EnsureDirs() error {
	for _, dir := range []string{p.ConfigDir, p.ModelsDir, p.LogDir, p.LaunchAgentsDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return nil
}
