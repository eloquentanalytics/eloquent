package config

import (
	"os"
	"path/filepath"
	"testing"
)

// TestResolveHonorsPoolHome backs the package doc-comment's claim that
// path resolution can be redirected via the environment for tests:
// setting ELOQUENT_POOL_HOME roots every path under the given home so a
// test never touches the user's real Application Support directory.
func TestResolveHonorsPoolHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ELOQUENT_POOL_HOME", home)

	p, err := Resolve()
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}

	wantConfigDir := filepath.Join(home, "Library", "Application Support", "EloquentPool")
	checks := map[string]struct{ got, want string }{
		"ConfigDir":        {p.ConfigDir, wantConfigDir},
		"ConfigFile":       {p.ConfigFile, filepath.Join(wantConfigDir, "config.json")},
		"ModelsDir":        {p.ModelsDir, filepath.Join(wantConfigDir, "models")},
		"LogDir":           {p.LogDir, filepath.Join(home, "Library", "Logs", "EloquentPool")},
		"LaunchAgentsDir":  {p.LaunchAgentsDir, filepath.Join(home, "Library", "LaunchAgents")},
		"LaunchAgentPlist": {p.LaunchAgentPlist, filepath.Join(home, "Library", "LaunchAgents", "com.eloquentanalytics.pool.plist")},
	}
	for name, c := range checks {
		if c.got != c.want {
			t.Errorf("%s = %q, want %q", name, c.got, c.want)
		}
	}
}

// TestEnsureDirsCreatesLayout verifies EnsureDirs materializes the
// on-disk layout under the redirected home and is idempotent.
func TestEnsureDirsCreatesLayout(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ELOQUENT_POOL_HOME", home)

	p, err := Resolve()
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if err := p.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs: %v", err)
	}
	// Second call must be a no-op, not an error.
	if err := p.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs (second call): %v", err)
	}
	for _, dir := range []string{p.ConfigDir, p.ModelsDir, p.LogDir, p.LaunchAgentsDir} {
		if !isDir(t, dir) {
			t.Errorf("expected directory to exist: %s", dir)
		}
	}
}

func isDir(t *testing.T, path string) bool {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return info.IsDir()
}
