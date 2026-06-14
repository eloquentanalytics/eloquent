package attestation

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// canonicalVectorFile is the shared cross-client contract: the Go CLI
// and the Swift desktop app both re-encode each vector's `input` to
// exactly `expectedCanonical` (UTF-8 bytes) per desktop-app.md §14.2
// (RFC 8785 JCS-style). Point the Swift test harness at the same file
// so the two implementations cannot drift on HTML escaping, key
// ordering, slash escaping, or number formatting.
const canonicalVectorFile = "testdata/canonical_vectors.json"

type canonicalVector struct {
	Name              string `json:"name"`
	Input             string `json:"input"`
	ExpectedCanonical string `json:"expectedCanonical"`
}

type canonicalVectorFileShape struct {
	Vectors []canonicalVector `json:"vectors"`
}

func loadCanonicalVectors(t *testing.T) []canonicalVector {
	t.Helper()
	raw, err := os.ReadFile(filepath.FromSlash(canonicalVectorFile))
	if err != nil {
		t.Fatalf("read canonical vectors: %v", err)
	}
	var parsed canonicalVectorFileShape
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("parse canonical vectors: %v", err)
	}
	if len(parsed.Vectors) == 0 {
		t.Fatalf("no canonical vectors loaded from %s", canonicalVectorFile)
	}
	return parsed.Vectors
}

// canonicalizeText drives the production canonical() emitter directly.
// It parses the raw JSON preserving number text via json.Number — the
// same decoding the fixed production pipeline uses — so the test
// isolates canonical()'s byte emission (HTML escaping, key order,
// slash handling, number passthrough). This is the exact emitter the
// cross-client contract must agree on.
func canonicalizeText(t *testing.T, input string) []byte {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader([]byte(input)))
	dec.UseNumber()
	var obj any
	if err := dec.Decode(&obj); err != nil {
		t.Fatalf("parse input %q: %v", input, err)
	}
	return canonical(obj)
}

// TestCanonicalVectorsMatchExpectedBytes is the cross-client contract
// test. It asserts the canonical() output equals the expected JCS
// bytes for representative payloads — including ones with < > &,
// unicode, escapes, slashes, and numbers. With the pre-fix Go code
// (encoding/json default HTML escaping) the < > & vectors FAIL because
// json.Marshal emits < / > / &.
func TestCanonicalVectorsMatchExpectedBytes(t *testing.T) {
	for _, vec := range loadCanonicalVectors(t) {
		vec := vec
		t.Run(vec.Name, func(t *testing.T) {
			got := canonicalizeText(t, vec.Input)
			if string(got) != vec.ExpectedCanonical {
				t.Fatalf("canonical bytes mismatch for %q\n  input:    %s\n  expected: %s\n  got:      %s",
					vec.Name, vec.Input, vec.ExpectedCanonical, string(got))
			}
		})
	}
}

// TestCanonicalDoesNotHTMLEscape pins the specific regression: the
// canonicalizer must NOT turn < > & into < > &.
func TestCanonicalDoesNotHTMLEscape(t *testing.T) {
	got := string(canonicalizeText(t, `{"text":"a<b>c&d"}`))
	if want := `{"text":"a<b>c&d"}`; got != want {
		t.Fatalf("HTML escaping regressed:\n  want: %s\n  got:  %s", want, got)
	}
}

// TestCanonicalJSONSHA256HexMatchesExpectedBytes verifies the public
// hashing entrypoint hashes the un-escaped canonical bytes, so the
// hash itself is the cross-client value.
func TestCanonicalJSONSHA256HexMatchesExpectedBytes(t *testing.T) {
	for _, vec := range loadCanonicalVectors(t) {
		vec := vec
		t.Run(vec.Name, func(t *testing.T) {
			gotHex, err := CanonicalJSONSHA256Hex([]byte(vec.Input))
			if err != nil {
				t.Fatalf("CanonicalJSONSHA256Hex(%q): %v", vec.Name, err)
			}
			sum := sha256.Sum256([]byte(vec.ExpectedCanonical))
			wantHex := hex.EncodeToString(sum[:])
			if gotHex != wantHex {
				t.Fatalf("hash mismatch for %q\n  want %s (over expected canonical bytes)\n  got  %s",
					vec.Name, wantHex, gotHex)
			}
		})
	}
}
