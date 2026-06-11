// Package launchd installs, starts, stops, and uninstalls the
// LaunchAgent that auto-starts the polling daemon at user login.
package launchd

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"text/template"
)

const Label = "com.eloquentanalytics.pool"

// PlistSpec describes the LaunchAgent we want installed.
type PlistSpec struct {
	Label            string
	ExecutablePath   string
	StandardOutPath  string
	StandardErrPath  string
	WorkingDirectory string
}

const plistTemplate = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{{.Label}}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{{.ExecutablePath}}</string>
        <string>run</string>
    </array>
    <key>WorkingDirectory</key>
    <string>{{.WorkingDirectory}}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
        <key>Crashed</key>
        <true/>
    </dict>
    <key>StandardOutPath</key>
    <string>{{.StandardOutPath}}</string>
    <key>StandardErrorPath</key>
    <string>{{.StandardErrPath}}</string>
    <key>ProcessType</key>
    <string>Background</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>ELOQUENT_POOL_LAUNCHED_BY_AGENT</key>
        <string>1</string>
    </dict>
</dict>
</plist>
`

// WritePlist renders and writes the LaunchAgent plist at the given
// path. Idempotent: overwrites if it exists.
func WritePlist(plistPath string, spec PlistSpec) error {
	t, err := template.New("plist").Parse(plistTemplate)
	if err != nil {
		return err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, spec); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		return err
	}
	return os.WriteFile(plistPath, buf.Bytes(), 0o644)
}

// Load loads the LaunchAgent so launchd starts it now and at every
// future login.
func Load(plistPath string) error {
	cmd := exec.Command("/bin/launchctl", "load", "-w", plistPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("launchctl load: %s: %w", strings.TrimSpace(string(out)), err)
	}
	return nil
}

// Unload removes the LaunchAgent from launchd. Does not delete the
// plist on disk — caller may also want to remove the file.
func Unload(plistPath string) error {
	cmd := exec.Command("/bin/launchctl", "unload", "-w", plistPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("launchctl unload: %s: %w", strings.TrimSpace(string(out)), err)
	}
	return nil
}

// Kickstart asks launchd to restart the service immediately.
func Kickstart(label string) error {
	uid := os.Getuid()
	target := fmt.Sprintf("gui/%d/%s", uid, label)
	cmd := exec.Command("/bin/launchctl", "kickstart", "-k", target)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("launchctl kickstart: %s: %w", strings.TrimSpace(string(out)), err)
	}
	return nil
}

// Status returns "running", "stopped", or an error.
func Status(label string) (string, error) {
	uid := os.Getuid()
	target := fmt.Sprintf("gui/%d/%s", uid, label)
	cmd := exec.Command("/bin/launchctl", "print", target)
	out, err := cmd.CombinedOutput()
	if err != nil {
		if strings.Contains(string(out), "Could not find service") {
			return "stopped", nil
		}
		return "", fmt.Errorf("launchctl print: %s: %w", strings.TrimSpace(string(out)), err)
	}
	if strings.Contains(string(out), "state = running") {
		return "running", nil
	}
	return "stopped", nil
}
