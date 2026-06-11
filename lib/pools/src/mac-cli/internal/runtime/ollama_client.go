package runtime

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

// OllamaClient speaks HTTP to a local Ollama instance over a Unix
// domain socket. Ollama exposes an OpenAI-compatible chat completions
// endpoint at /v1/chat/completions, so the call/response shapes pass
// through to the pool's complete service unchanged.
type OllamaClient struct {
	SocketPath string
	HTTP       *http.Client
}

// baseURL returns the HTTP base for requests against this client.
// For Unix sockets the host portion of the URL is irrelevant
// (overridden by the dialer) so we still use a stand-in; for TCP
// targets the host:port must match what Ollama is bound to, because
// Ollama 0.30+ enforces strict Host-header origin checks against
// localhost/127.0.0.1/0.0.0.0 by default.
func (c *OllamaClient) baseURL() string {
	if isUnixSocketPath(c.SocketPath) {
		return "http://localhost"
	}
	return "http://" + c.SocketPath
}

// NewOllamaClient builds a client that talks to Ollama at the given
// endpoint. The endpoint is either:
//   - a filesystem path beginning with `/` — used as a Unix socket
//   - a host:port — used as a TCP target (adoption mode, when the
//     user already has `ollama serve` running)
//
// The fake c.baseURL() + "" hostname in the request URLs is required
// by the stdlib's URL parser but is never resolved — every request
// actually goes to the configured endpoint via the custom transport.
func NewOllamaClient(endpoint string) *OllamaClient {
	dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		if isUnixSocketPath(endpoint) {
			return d.DialContext(ctx, "unix", endpoint)
		}
		return d.DialContext(ctx, "tcp", endpoint)
	}
	transport := &http.Transport{DialContext: dial}
	return &OllamaClient{
		SocketPath: endpoint,
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   5 * time.Minute, // long enough for big-model inferences
		},
	}
}

// Health probes Ollama's /api/version endpoint. Used by the
// supervisor's readiness wait and by `inference test`.
func (c *OllamaClient) Health(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL() + "/api/version", nil)
	if err != nil {
		return "", err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return "", fmt.Errorf("ollama health HTTP %d: %s", resp.StatusCode, string(body))
	}
	var v struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(body, &v); err != nil {
		return "", err
	}
	return v.Version, nil
}

// ListModels returns the local Ollama model catalog (whatever's been
// pulled). Used to verify that an enrollment's declared model is
// actually present before starting its polling loop.
func (c *OllamaClient) ListModels(ctx context.Context) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL() + "/api/tags", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("ollama tags HTTP %d: %s", resp.StatusCode, string(body))
	}
	var tags struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &tags); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(tags.Models))
	for _, m := range tags.Models {
		out = append(out, m.Name)
	}
	return out, nil
}

// ChatCompletion forwards an OpenAI-shaped chat-completion request
// to Ollama and returns the raw response body. The body is already
// OpenAI-shaped (Ollama's /v1 endpoint does the translation), so the
// daemon can hand it straight to the pool's complete service.
func (c *OllamaClient) ChatCompletion(ctx context.Context, requestJSON []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(
		ctx, http.MethodPost,
		c.baseURL() + "/v1/chat/completions",
		bytes.NewReader(requestJSON),
	)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("ollama chat HTTP %d: %s", resp.StatusCode, string(body))
	}
	return body, nil
}
