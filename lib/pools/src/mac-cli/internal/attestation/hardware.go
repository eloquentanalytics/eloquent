package attestation

import (
	"os/exec"
	"runtime"
	"strconv"
	"strings"
)

// HardwareProfile is a snapshot of the host's chip, RAM, OS, and
// security posture. Embedded in every Envelope. Mirror of the Swift
// HardwareProfile.swift — same field names so the server treats both
// clients' submissions identically.
type HardwareProfile struct {
	Chip                string `json:"chip"`
	ChipFamily          string `json:"chipFamily"`
	TotalRAMBytes       uint64 `json:"totalRAMBytes"`
	OSVersion           string `json:"osVersion"`
	ModelIdentifier     string `json:"modelIdentifier"`
	SIPEnabled          bool   `json:"sipEnabled"`
	BootArgsEmpty       bool   `json:"bootArgsEmpty"`
	SoftwareUpdateLevel string `json:"softwareUpdateLevel"`
}

// CurrentHardware reads the live profile from system APIs. Cheap
// but not free (a handful of sysctl + csrutil + nvram shellouts).
func CurrentHardware() HardwareProfile {
	chip := sysctlString("machdep.cpu.brand_string")
	return HardwareProfile{
		Chip:                chip,
		ChipFamily:          chipFamily(chip),
		TotalRAMBytes:       sysctlUint64("hw.memsize"),
		OSVersion:           osVersion(),
		ModelIdentifier:     sysctlString("hw.model"),
		SIPEnabled:          sipEnabled(),
		BootArgsEmpty:       bootArgsEmpty(),
		SoftwareUpdateLevel: softwareUpdateLevel(),
	}
}

func sysctlString(name string) string {
	out, err := exec.Command("/usr/sbin/sysctl", "-n", name).Output()
	if err != nil {
		return "unknown"
	}
	return strings.TrimSpace(string(out))
}

func sysctlUint64(name string) uint64 {
	out, err := exec.Command("/usr/sbin/sysctl", "-n", name).Output()
	if err != nil {
		return 0
	}
	n, err := strconv.ParseUint(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

// chipFamily parses "Apple M3 Max" → "M3", "Apple M4 Pro" → "M4".
func chipFamily(brand string) string {
	for _, token := range strings.Fields(brand) {
		if len(token) >= 2 && token[0] == 'M' {
			rest := token[1:]
			allDigits := true
			for _, r := range rest {
				if r < '0' || r > '9' {
					allDigits = false
					break
				}
			}
			if allDigits {
				return token
			}
		}
	}
	return "unknown"
}

func osVersion() string {
	out, err := exec.Command("/usr/bin/sw_vers", "-productVersion").Output()
	if err != nil {
		return runtime.GOOS
	}
	return "macOS " + strings.TrimSpace(string(out))
}

func sipEnabled() bool {
	out, err := exec.Command("/usr/bin/csrutil", "status").CombinedOutput()
	if err != nil {
		// csrutil unavailable (sandbox / recovery) — assume enabled.
		return true
	}
	return strings.Contains(strings.ToLower(string(out)), "enabled")
}

func bootArgsEmpty() bool {
	out, err := exec.Command("/usr/sbin/nvram", "boot-args").CombinedOutput()
	if err != nil {
		// nvram returns non-zero when the variable doesn't exist;
		// that means boot-args is empty.
		return true
	}
	// Output is "boot-args\t<value>\n".
	line := strings.TrimSpace(string(out))
	if i := strings.IndexByte(line, '\t'); i >= 0 {
		return strings.TrimSpace(line[i+1:]) == ""
	}
	return true
}

// softwareUpdateLevel reports whether the host has pending OS / Safari
// updates, per the spec's hardware profile (desktop-app.md §16.1).
// Probed with `softwareupdate -l --no-scan`: it reuses the most recent
// system scan instead of triggering a fresh (slow, network-bound) one,
// keeping the profile cheap to build like the other probes here.
//
//   - "current"          — no new software available
//   - "updates-pending"  — one or more updates are waiting
//   - "unknown"          — the probe is unavailable (sandbox) or errored
func softwareUpdateLevel() string {
	out, err := exec.Command("/usr/sbin/softwareupdate", "-l", "--no-scan").CombinedOutput()
	if err != nil {
		return "unknown"
	}
	text := strings.ToLower(string(out))
	switch {
	case strings.Contains(text, "no new software available"):
		return "current"
	case strings.Contains(text, "found the following"):
		return "updates-pending"
	default:
		return "unknown"
	}
}
