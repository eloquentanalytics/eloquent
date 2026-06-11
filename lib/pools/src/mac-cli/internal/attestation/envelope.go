// Package attestation builds the per-completion envelope and the
// canonical-JSON hash function. Mirror of the Swift implementation
// in lib/pools/src/desktop/Sources/EloquentPool/Attestation/
// AssertionEnvelope.swift — same canonical encoding rules so server-
// side verification works identically across clients.
package attestation

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
)

// RuntimeKind names the inference path used to produce a result.
type RuntimeKind string

const (
	RuntimeOllama      RuntimeKind = "ollama"
	RuntimeMLX         RuntimeKind = "mlx"
	RuntimeHostedRelay RuntimeKind = "hosted_relay"
)

// Envelope is the canonical structured data signed by every
// completion. The CLI does NOT have App Attest, so the envelope is
// sent without a Secure-Enclave signature; the server-side
// truthfulness check relies on probe canaries, hardware self-
// attestation, and content hashing instead. The envelope shape stays
// identical to the desktop app's so we can swap the signing layer in
// later without changing the wire format.
//
// JSON tag order is deliberately the field-declaration order; the
// CanonicalBytes function re-emits with sorted keys so the wire form
// is encoding-stable.
type Envelope struct {
	AppVersion        string          `json:"appVersion"`
	AppBinaryHash     string          `json:"appBinaryHash"`
	RuntimeKind       RuntimeKind     `json:"runtimeKind"`
	RuntimeVersion    string          `json:"runtimeVersion"`
	RuntimeBinaryHash string          `json:"runtimeBinaryHash"`
	WeightsHash       string          `json:"weightsHash"`
	ModelID           string          `json:"modelId"`
	SpecialistHandle  string          `json:"specialistHandle"`
	JobID             string          `json:"jobId"`
	PromptHash        string          `json:"promptHash"`
	OutputHash        string          `json:"outputHash"`
	ChallengeNonce    string          `json:"challengeNonce"`
	TimestampMs       int64           `json:"timestampMs"`
	Hardware          HardwareProfile `json:"hardware"`
}

// CanonicalBytes returns the envelope encoded as JSON with sorted
// keys and no extra whitespace. Both ends compute SHA-256 over these
// bytes so verification is reproducible.
func (e Envelope) CanonicalBytes() ([]byte, error) {
	raw, err := json.Marshal(e)
	if err != nil {
		return nil, fmt.Errorf("envelope marshal: %w", err)
	}
	var obj any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, fmt.Errorf("envelope reparse: %w", err)
	}
	return canonical(obj), nil
}

// CanonicalHashHex returns the SHA-256 hex of the canonical bytes.
func (e Envelope) CanonicalHashHex() (string, error) {
	bytes, err := e.CanonicalBytes()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(bytes)
	return hex.EncodeToString(sum[:]), nil
}

// CanonicalJSONSHA256Hex re-encodes an arbitrary JSON body in
// canonical form (sorted keys, no whitespace) and returns its SHA-256
// hex. Use this for promptHash / outputHash so the hash is stable
// across whitespace and key-order differences in the input.
func CanonicalJSONSHA256Hex(raw []byte) (string, error) {
	var obj any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return "", fmt.Errorf("canonical hash: parse: %w", err)
	}
	canon := canonical(obj)
	sum := sha256.Sum256(canon)
	return hex.EncodeToString(sum[:]), nil
}

// canonical re-emits a parsed JSON value with sorted object keys and
// no extraneous whitespace. Recursively walks objects and arrays.
func canonical(v any) []byte {
	var buf bytes.Buffer
	writeCanonical(&buf, v)
	return buf.Bytes()
}

func writeCanonical(buf *bytes.Buffer, v any) {
	switch val := v.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		if val {
			buf.WriteString("true")
		} else {
			buf.WriteString("false")
		}
	case float64:
		raw, _ := json.Marshal(val)
		buf.Write(raw)
	case string:
		raw, _ := json.Marshal(val)
		buf.Write(raw)
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k := range val {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			raw, _ := json.Marshal(k)
			buf.Write(raw)
			buf.WriteByte(':')
			writeCanonical(buf, val[k])
		}
		buf.WriteByte('}')
	case []any:
		buf.WriteByte('[')
		for i, item := range val {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeCanonical(buf, item)
		}
		buf.WriteByte(']')
	default:
		raw, _ := json.Marshal(val)
		buf.Write(raw)
	}
}
