// Package runtime owns model weight verification, the model catalog,
// and the Ollama subprocess supervisor.
package runtime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ErrHashMismatch is returned when a weights file's actual SHA-256
// does not equal the expected one.
type ErrHashMismatch struct {
	Path     string
	Expected string
	Actual   string
}

func (e *ErrHashMismatch) Error() string {
	return fmt.Sprintf("weights: hash mismatch at %s: expected %s got %s",
		e.Path, e.Expected, e.Actual)
}

// Manifest is the sibling .sha256 file we write next to a verified
// weights file. The daemon re-reads it at every load to guard against
// post-download tampering or disk corruption.
type Manifest struct {
	ModelID    string    `json:"model_id"`
	SHA256     string    `json:"sha256"`
	VerifiedAt time.Time `json:"verified_at"`
}

// SHA256File hashes a file in streaming mode (chunked) so multi-GB
// weights don't have to fit in memory.
func SHA256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Verify hashes the file and asserts it matches expected.
func Verify(path, expected string) error {
	actual, err := SHA256File(path)
	if err != nil {
		return err
	}
	expected = strings.ToLower(expected)
	if actual != expected {
		return &ErrHashMismatch{Path: path, Expected: expected, Actual: actual}
	}
	return nil
}

// WriteManifest writes the sibling .sha256 file for a verified
// weights file. Subsequent load-time verifications re-read this and
// re-hash the file to catch drift.
func WriteManifest(weightsPath, modelID, sha256hex string) error {
	m := Manifest{
		ModelID:    modelID,
		SHA256:     strings.ToLower(sha256hex),
		VerifiedAt: time.Now().UTC(),
	}
	bytes, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(manifestPath(weightsPath), bytes, 0o644)
}

// VerifyLoadTime is called every time the daemon hands a weights
// file to Ollama. It rereads the sibling manifest and re-hashes the
// file. If they disagree, the weights have drifted (tampering or
// disk corruption) and the caller must refuse to load.
func VerifyLoadTime(weightsPath string) (*Manifest, error) {
	mpath := manifestPath(weightsPath)
	bytes, err := os.ReadFile(mpath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("weights: manifest missing at %s", mpath)
		}
		return nil, err
	}
	var m Manifest
	if err := json.Unmarshal(bytes, &m); err != nil {
		return nil, fmt.Errorf("weights: malformed manifest at %s: %w", mpath, err)
	}
	if err := Verify(weightsPath, m.SHA256); err != nil {
		return nil, err
	}
	return &m, nil
}

func manifestPath(weightsPath string) string {
	dir := filepath.Dir(weightsPath)
	name := filepath.Base(weightsPath)
	return filepath.Join(dir, name+".sha256")
}
