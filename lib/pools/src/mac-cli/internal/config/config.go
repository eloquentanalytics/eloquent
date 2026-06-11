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
	CompleteURL string       `json:"complete_base_url,omitempty"`
}

// Enrollment is the local record of an enrollment registered with
// the pool. The actual specialist API key lives in Keychain keyed by
// the SpecialistID.
type Enrollment struct {
	ID               string `json:"id"`                          // pool-side uuid
	Handle           string `json:"handle"`                      // addressable slug
	SpecialistID     string `json:"specialist_id"`               // account.specialists.id
	Mode             string `json:"mode"`                        // self_hosted, hosted_relay
	ModelID          string `json:"model_id,omitempty"`          // self_hosted only
	WeightsPath      string `json:"weights_path,omitempty"`      // self_hosted only
	RelayProvider    string `json:"relay_provider,omitempty"`    // hosted_relay only
	ContractVersion  string `json:"contract_version,omitempty"`
}

// RelaySlot records that the participant has configured a hosted-
// relay provider. The credential itself lives in Keychain.
type RelaySlot struct {
	Provider     string `json:"provider"`
	KeyPrefix    string `json:"key_prefix"`
	LastVerified string `json:"last_verified,omitempty"` // RFC3339
}

// defaultPoolURL is the production pool service. Overrides via
// ELOQUENT_POOL_URL env var (useful for staging / local dev).
const (
	defaultPoolURL     = "https://pools.eloquentanalytics.com"
	defaultCompleteURL = "https://complete.eloquentanalytics.com"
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

	cfg := &Config{
		PoolBaseURL: defaultPoolURL,
		CompleteURL: defaultCompleteURL,
	}
	bytes, err := os.ReadFile(p.ConfigFile)
	if err != nil {
		if os.IsNotExist(err) {
			cached = cfg
			return cfg, nil
		}
		return nil, fmt.Errorf("read config: %w", err)
	}
	if err := json.Unmarshal(bytes, cfg); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	if cfg.PoolBaseURL == "" {
		cfg.PoolBaseURL = defaultPoolURL
	}
	if cfg.CompleteURL == "" {
		cfg.CompleteURL = defaultCompleteURL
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
