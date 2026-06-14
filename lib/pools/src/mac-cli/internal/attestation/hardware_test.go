package attestation

import (
	"encoding/json"
	"testing"
)

// TestHardwareProfileFieldSet pins the wire contract for the hardware
// profile: the server treats the Go CLI's and the Swift app's
// submissions identically, so the JSON key set must match the spec
// (desktop-app.md §16.1) exactly — eight fields, no more, no less. The
// softwareUpdateLevel key is the field added for pools_d4.
func TestHardwareProfileFieldSet(t *testing.T) {
	want := []string{
		"chip",
		"chipFamily",
		"totalRAMBytes",
		"osVersion",
		"modelIdentifier",
		"sipEnabled",
		"bootArgsEmpty",
		"softwareUpdateLevel",
	}

	raw, err := json.Marshal(HardwareProfile{})
	if err != nil {
		t.Fatalf("marshal HardwareProfile: %v", err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal HardwareProfile JSON: %v", err)
	}

	if len(got) != len(want) {
		t.Fatalf("HardwareProfile has %d JSON fields, want %d: %s", len(got), len(want), raw)
	}
	for _, key := range want {
		if _, ok := got[key]; !ok {
			t.Errorf("HardwareProfile JSON missing %q field; got %s", key, raw)
		}
	}
}

// TestSoftwareUpdateLevelDomain checks the live probe only ever returns
// one of the documented values, so the server's policy switch over the
// field never sees an unexpected string. The probe shells out to
// softwareupdate; whatever this host's state, the output must be in the
// closed set.
func TestSoftwareUpdateLevelDomain(t *testing.T) {
	got := softwareUpdateLevel()
	switch got {
	case "current", "updates-pending", "unknown":
		// ok
	default:
		t.Fatalf("softwareUpdateLevel() = %q, want one of current/updates-pending/unknown", got)
	}
}

// TestChipFamily exercises the chip-brand parser independent of any
// shellout, so the (modelId, chipFamily) tokens-per-second sanity check
// (desktop-app.md §16.2) can rely on a stable family string.
func TestChipFamily(t *testing.T) {
	cases := []struct {
		brand string
		want  string
	}{
		{"Apple M3 Max", "M3"},
		{"Apple M4 Pro", "M4"},
		{"Apple M1", "M1"},
		{"Apple M2 Ultra", "M2"},
		{"Intel(R) Core(TM) i9", "unknown"},
		{"", "unknown"},
	}
	for _, tc := range cases {
		if got := chipFamily(tc.brand); got != tc.want {
			t.Errorf("chipFamily(%q) = %q, want %q", tc.brand, got, tc.want)
		}
	}
}
