package cli

import "testing"

// TestLooksLikeClosedFrontierKey pins the paste-time rejection of
// closed-frontier vendor keys (pool spec forbids them for relay work)
// while letting the open-weights relay key shapes through. The Google
// "AIza" case is the regression guarded by pools_d7.
func TestLooksLikeClosedFrontierKey(t *testing.T) {
	cases := []struct {
		name string
		key  string
		want bool
	}{
		// Closed-frontier — must be rejected.
		{"anthropic", "sk-ant-api03-abcdef0123456789", true},
		{"openai_project", "sk-proj-abcdef0123456789", true},
		{"openai_svcacct", "sk-svcacct-abcdef0123456789", true},
		{"openai_legacy", "sk-abcdef0123456789", true},
		{"google_gemini", "AIzaSyA0123456789abcdefXYZ", true},

		// Open-weights relay keys — must pass.
		{"together", "tgp_v1_abcdef0123456789", false},
		{"fireworks", "fw_abcdef0123456789", false},
		{"groq", "gsk_abcdef0123456789", false},
		{"openrouter", "or-v1-abcdef0123456789", false},
		{"empty", "", false},

		// Boundary: the bare prefix with no key body is not a key.
		{"bare_sk_prefix_only", "sk-", false},
		{"bare_aiza_prefix_only", "AIza", false},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			if got := looksLikeClosedFrontierKey(tc.key); got != tc.want {
				t.Fatalf("looksLikeClosedFrontierKey(%q) = %v, want %v", tc.key, got, tc.want)
			}
		})
	}
}

// TestIsSupportedRelay locks the supported open-weights relay set so a
// typo in the switch can't silently accept (or reject) a provider.
func TestIsSupportedRelay(t *testing.T) {
	supported := []string{"openrouter", "together", "fireworks", "groq", "cerebras", "deepinfra"}
	for _, p := range supported {
		if !isSupportedRelay(p) {
			t.Errorf("isSupportedRelay(%q) = false, want true", p)
		}
	}
	for _, p := range []string{"openai", "anthropic", "google", "", "Together"} {
		if isSupportedRelay(p) {
			t.Errorf("isSupportedRelay(%q) = true, want false", p)
		}
	}
}

// TestSafePrefix verifies the credential-display helper never panics on
// short inputs and truncates as expected.
func TestSafePrefix(t *testing.T) {
	cases := []struct {
		in   string
		n    int
		want string
	}{
		{"abcdefgh", 6, "abcdef"},
		{"abc", 6, "abc"}, // shorter than n: return whole string
		{"", 6, ""},
		{"abcdef", 6, "abcdef"},
	}
	for _, tc := range cases {
		if got := safePrefix(tc.in, tc.n); got != tc.want {
			t.Errorf("safePrefix(%q, %d) = %q, want %q", tc.in, tc.n, got, tc.want)
		}
	}
}
