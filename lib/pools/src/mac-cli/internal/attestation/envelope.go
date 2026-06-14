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
// keys, no extra whitespace, and NO HTML escaping of < > & — the
// RFC 8785 JCS-style form pinned in desktop-app.md §14.2. Both ends
// compute SHA-256 over these bytes so verification is reproducible
// across the Go CLI and the Swift desktop app.
func (e Envelope) CanonicalBytes() ([]byte, error) {
	raw, err := marshalNoHTMLEscape(e)
	if err != nil {
		return nil, fmt.Errorf("envelope marshal: %w", err)
	}
	obj, err := parseJSONPreservingNumbers(raw)
	if err != nil {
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
// canonical form (sorted keys, no whitespace, no HTML escaping;
// desktop-app.md §14.2) and returns its SHA-256 hex. Use this for
// promptHash / outputHash so the hash is stable across whitespace and
// key-order differences in the input and identical to the Swift side.
func CanonicalJSONSHA256Hex(raw []byte) (string, error) {
	obj, err := parseJSONPreservingNumbers(raw)
	if err != nil {
		return "", fmt.Errorf("canonical hash: parse: %w", err)
	}
	canon := canonical(obj)
	sum := sha256.Sum256(canon)
	return hex.EncodeToString(sum[:]), nil
}

// parseJSONPreservingNumbers unmarshals into an interface{} tree while
// keeping numeric tokens as json.Number (their original source text)
// instead of float64. This avoids float re-formatting drift — large
// integers like timestampMs keep full precision and integers are not
// re-emitted in exponent form — so the canonical bytes match Swift's.
func parseJSONPreservingNumbers(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var obj any
	if err := dec.Decode(&obj); err != nil {
		return nil, err
	}
	return obj, nil
}

// marshalNoHTMLEscape encodes v to JSON without HTML-escaping < > &.
// The default json.Marshal escapes those to < > &, which
// diverges from Swift's JSONEncoder; SetEscapeHTML(false) matches it.
func marshalNoHTMLEscape(v any) ([]byte, error) {
	var sb bytes.Buffer
	enc := json.NewEncoder(&sb)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	// json.Encoder.Encode appends a trailing newline; trim it.
	out := sb.Bytes()
	if n := len(out); n > 0 && out[n-1] == '\n' {
		out = out[:n-1]
	}
	return out, nil
}

// canonical re-emits a parsed JSON value with sorted object keys, no
// extraneous whitespace, and no HTML escaping (RFC 8785 JCS-style;
// desktop-app.md §14.2). Recursively walks objects and arrays.
func canonical(v any) []byte {
	var buf bytes.Buffer
	writeCanonical(&buf, v)
	return buf.Bytes()
}

// writeToken writes a single JSON scalar (string, number, etc.) using
// the non-HTML-escaping encoder so < > & survive literally and the
// emitted bytes match the Swift canonical form.
func writeToken(buf *bytes.Buffer, v any) {
	raw, err := marshalNoHTMLEscape(v)
	if err != nil {
		// Unencodable values shouldn't reach here for JSON-parsed
		// input; emit null to keep output well-formed.
		buf.WriteString("null")
		return
	}
	buf.Write(raw)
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
	case json.Number:
		// Carry the numeric token through verbatim — no float
		// re-formatting, full integer precision.
		buf.WriteString(val.String())
	case float64:
		// Fallback for trees parsed without UseNumber.
		writeToken(buf, val)
	case string:
		writeToken(buf, val)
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
			writeToken(buf, k)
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
		writeToken(buf, val)
	}
}
