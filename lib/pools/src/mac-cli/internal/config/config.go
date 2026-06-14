package config

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"
)

// Config is the on-disk daemon and CLI configuration. Non-sensitive
// state only — credentials live in the Keychain vault.
type Config struct {
	IdentityID  string       `json:"identity_id,omitempty"`
	Email       string       `json:"email,omitempty"`
	Enrollments []Enrollment `json:"enrollments,omitempty"`
	Relays      []RelaySlot  `json:"relays,omitempty"`
	PoolBaseURL string       `json:"pool_base_url,omitempty"`
	JobsURL     string       `json:"jobs_base_url,omitempty"`

	// LegacyCompleteURL accepts the pre-rename `complete_base_url` key
	// from configs written by older builds (the job board was renamed
	// complete→jobs). Read-only backward compat: Load folds a non-empty
	// value into JobsURL when the new key is absent, then clears it so
	// Save (which omits empty) never re-emits the legacy key. Existing
	// installs in the field keep working without a manual edit. See
	// lib/jobs/spec/RENAME.md §7.
	LegacyCompleteURL string `json:"complete_base_url,omitempty"`
}

// Enrollment is the local record of an enrollment registered with
// the pool. The actual specialist API key lives in Keychain keyed by
// the SpecialistID.
type Enrollment struct {
	ID              string `json:"id"`                       // pool-side uuid
	Handle          string `json:"handle"`                   // addressable slug
	SpecialistID    string `json:"specialist_id"`            // account.specialists.id
	Mode            string `json:"mode"`                     // self_hosted, hosted_relay
	ModelID         string `json:"model_id,omitempty"`       // self_hosted only
	WeightsPath     string `json:"weights_path,omitempty"`   // self_hosted only
	RelayProvider   string `json:"relay_provider,omitempty"` // hosted_relay only
	ContractVersion string `json:"contract_version,omitempty"`
}

// RelaySlot records that the participant has configured a hosted-
// relay provider. The credential itself lives in Keychain.
type RelaySlot struct {
	Provider     string `json:"provider"`
	KeyPrefix    string `json:"key_prefix"`
	LastVerified string `json:"last_verified,omitempty"` // RFC3339
}

// defaultPoolURL is the production pool service, used when the config
// file omits pool_base_url. Override it by editing pool_base_url in the
// on-disk config (see Load / Save).
const (
	defaultPoolURL = "https://pools.eloquentanalytics.com"
	defaultJobsURL = "https://jobs.eloquentanalytics.com"
)

var (
	mu     sync.Mutex
	cached *Config
)

// Load reads the config file. Returns a zero-value config if no file
// exists yet. Cached in process; concurrent calls share state.
func Load(p Paths) (*Config, error) {
	mu.Lock()
	defer mu.Unlock()

	if cached != nil {
		return cached, nil
	}

	cfg := &Config{}
	bytes, err := os.ReadFile(p.ConfigFile)
	if err != nil {
		if os.IsNotExist(err) {
			cfg.PoolBaseURL = defaultPoolURL
			cfg.JobsURL = defaultJobsURL
			cached = cfg
			return cfg, nil
		}
		return nil, fmt.Errorf("read config: %w", err)
	}
	// Unmarshal into a zero-value cfg so an absent key leaves the field
	// empty (not pre-seeded with a default). The empty-checks below then
	// apply defaults and fold the legacy key only when truly absent.
	if err := json.Unmarshal(bytes, cfg); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	// Backward compat: a config written by a pre-rename build carries
	// `complete_base_url` and no `jobs_base_url`. Fold the legacy value
	// into JobsURL, then clear it so the next Save drops the old key.
	if cfg.LegacyCompleteURL != "" {
		if cfg.JobsURL == "" {
			cfg.JobsURL = cfg.LegacyCompleteURL
		}
		cfg.LegacyCompleteURL = ""
	}
	if cfg.PoolBaseURL == "" {
		cfg.PoolBaseURL = defaultPoolURL
	}
	if cfg.JobsURL == "" {
		cfg.JobsURL = defaultJobsURL
	}
	cached = cfg
	return cfg, nil
}

// Save persists the config atomically. Acquires the same mutex as
// Load so writers are serialized.
func Save(p Paths, cfg *Config) error {
	mu.Lock()
	defer mu.Unlock()

	if err := p.EnsureDirs(); err != nil {
		return err
	}

	bytes, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := p.ConfigFile + ".tmp"
	if err := os.WriteFile(tmp, bytes, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, p.ConfigFile); err != nil {
		return err
	}
	cached = cfg
	return nil
}
