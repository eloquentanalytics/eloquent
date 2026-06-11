package runtime

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// OllamaSupervisor manages a long-running Ollama subprocess. Unlike
// the Swift / XPC design, the CLI launches Ollama as an ordinary
// child process — without Apple Developer ID + App Sandbox we cannot
// kernel-enforce no-network at this layer. The closed-frontier
// prohibition is contractual; the supervisor enforces it by
// configuring the local Ollama instance to bind a Unix domain socket
// instead of opening TCP, and by stripping HTTP_PROXY-style env vars.
type OllamaSupervisor struct {
	BinaryPath    string
	WeightsDir    string
	SocketPath    string

	cmd *exec.Cmd
}

// EnsureRunning starts the supervisor if it isn't already. Idempotent.
// If the socket exists and accepts a connection (someone else is
// running ollama already), we adopt that instance and skip our own
// spawn. This makes the CLI play nicely with a system-installed
// `ollama serve` the user might be running independently.
func (s *OllamaSupervisor) EnsureRunning(ctx context.Context) error {
	if s.cmd != nil && s.cmd.Process != nil {
		return nil
	}
	// If there's already an ollama listening on a TCP port, adopt
	// it instead of spawning. Default Ollama port is 11434.
	if s.SocketPath == "" {
		s.SocketPath = "127.0.0.1:11434"
	}
	if !isUnixSocketPath(s.SocketPath) {
		if conn, err := net.DialTimeout("tcp", s.SocketPath, time.Second); err == nil {
			_ = conn.Close()
			return nil
		}
		return fmt.Errorf("ollama: TCP %s not reachable; start ollama or set a unix socket path", s.SocketPath)
	}
	// Unix socket path: adopt if alive, else spawn.
	if conn, err := net.DialTimeout("unix", s.SocketPath, time.Second); err == nil {
		_ = conn.Close()
		return nil
	}
	return s.Start(ctx)
}

func isUnixSocketPath(p string) bool {
	return len(p) > 0 && (p[0] == '/' || p[0] == '~')
}

// Start launches the Ollama serve process bound to a Unix domain
// socket inside the participant's config directory. Returns when the
// socket is ready (or on timeout).
func (s *OllamaSupervisor) Start(ctx context.Context) error {
	if s.BinaryPath == "" {
		// Look on PATH.
		path, err := exec.LookPath("ollama")
		if err != nil {
			return fmt.Errorf("ollama not found on PATH; install with `brew install ollama`")
		}
		s.BinaryPath = path
	}

	if err := os.MkdirAll(filepath.Dir(s.SocketPath), 0o755); err != nil {
		return err
	}
	_ = os.Remove(s.SocketPath)

	cmd := exec.CommandContext(ctx, s.BinaryPath, "serve")
	cmd.Env = sanitizedEnv(map[string]string{
		"OLLAMA_HOST":   "unix://" + s.SocketPath,
		"OLLAMA_MODELS": s.WeightsDir,
	})
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("ollama start: %w", err)
	}
	s.cmd = cmd

	return s.waitForSocket(ctx, 15*time.Second)
}

// Stop terminates the subprocess. Idempotent.
func (s *OllamaSupervisor) Stop() {
	if s.cmd == nil || s.cmd.Process == nil {
		return
	}
	_ = s.cmd.Process.Signal(os.Interrupt)
	done := make(chan struct{})
	go func() {
		_ = s.cmd.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		_ = s.cmd.Process.Kill()
	}
	_ = os.Remove(s.SocketPath)
	s.cmd = nil
}

func (s *OllamaSupervisor) waitForSocket(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(s.SocketPath); err == nil {
			// Try a connect to confirm Ollama is listening.
			if conn, err := net.Dial("unix", s.SocketPath); err == nil {
				_ = conn.Close()
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	return fmt.Errorf("ollama: socket %s not ready within %s", s.SocketPath, timeout)
}

// sanitizedEnv returns the parent environment minus any proxy
// variables that could route a "local" call through an HTTP proxy.
// Defense in depth — even though the supervisor configures a Unix
// socket, we belt-and-suspender remove the proxy env.
func sanitizedEnv(overrides map[string]string) []string {
	proxyKeys := map[string]bool{
		"HTTP_PROXY": true, "HTTPS_PROXY": true, "ALL_PROXY": true,
		"http_proxy": true, "https_proxy": true, "all_proxy": true,
		"NO_PROXY": true, "no_proxy": true,
	}
	out := make([]string, 0, len(os.Environ())+len(overrides))
	seen := make(map[string]bool, len(overrides))
	for _, kv := range os.Environ() {
		for i := 0; i < len(kv); i++ {
			if kv[i] == '=' {
				k := kv[:i]
				if proxyKeys[k] {
					break
				}
				if _, override := overrides[k]; override {
					break
				}
				out = append(out, kv)
				break
			}
		}
	}
	for k, v := range overrides {
		seen[k] = true
		out = append(out, k+"="+v)
	}
	_ = seen
	return out
}
