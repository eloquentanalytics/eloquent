// Package vault wraps the macOS Keychain for the CLI's secret storage.
// All credentials (OAuth session, specialist API keys, hosted-relay
// vendor keys) live here. The Keychain entries are accessible only
// while the user is logged in (kSecAttrAccessibleWhenUnlocked, the
// go-keyring default on macOS).
package vault

import (
	"errors"
	"fmt"

	"github.com/zalando/go-keyring"
)

// Service is the macOS Keychain "service" namespace for the CLI.
const Service = "com.eloquentanalytics.pool"

var ErrNotFound = errors.New("vault: entry not found")

// Set writes a value under the given account name. Overwrites if it
// exists.
func Set(account, value string) error {
	if err := keyring.Set(Service, account, value); err != nil {
		return fmt.Errorf("vault: write %q: %w", account, err)
	}
	return nil
}

// Get reads a value by account name. Returns ErrNotFound if absent.
func Get(account string) (string, error) {
	value, err := keyring.Get(Service, account)
	if err != nil {
		if errors.Is(err, keyring.ErrNotFound) {
			return "", ErrNotFound
		}
		return "", fmt.Errorf("vault: read %q: %w", account, err)
	}
	return value, nil
}

// Delete removes a value. Returns nil if it wasn't there to begin
// with.
func Delete(account string) error {
	if err := keyring.Delete(Service, account); err != nil {
		if errors.Is(err, keyring.ErrNotFound) {
			return nil
		}
		return fmt.Errorf("vault: delete %q: %w", account, err)
	}
	return nil
}

// Canonical Keychain account names. Centralized here so spelling
// drifts across the codebase are obvious.
const (
	AccountOAuthSession = "oauth.session"
	AccountIdentity     = "identity.id"
)

// SpecialistKeyAccount is the Keychain account for a specialist's
// API key, scoped by enrollment handle so a single identity with
// many enrollments doesn't collide.
func SpecialistKeyAccount(handle string) string {
	return "specialist.api_key." + handle
}

// RelayKeyAccount is the Keychain account for a hosted-relay
// provider's API key.
func RelayKeyAccount(provider string) string {
	return "relay.api_key." + provider
}
