// Package complete is the HTTP client for the complete job board
// (complete.eloquentanalytics.com). The polling daemon uses this to
// pull work and post results with attestation headers.
package complete

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

type Client struct {
	BaseURL string
	HTTP    *http.Client
}

func New(baseURL string) *Client {
	return &Client{
		BaseURL: baseURL,
		HTTP: &http.Client{
			Timeout: 90 * time.Second,
		},
	}
}

// PendingJob is the envelope complete returns from POST /v1/jobs/next.
type PendingJob struct {
	ID               string          `json:"id"`
	AttestationNonce string          `json:"attestation_nonce"`
	Request          json.RawMessage `json:"request"`
	DeadlineAt       string          `json:"deadline_at,omitempty"`
}

// FetchNext does a long-poll for the next pending job bound to this
// specialist. Returns nil, nil if the queue is empty (204).
func (c *Client) FetchNext(ctx context.Context, apiKey string, waitSeconds int) (*PendingJob, error) {
	url := c.BaseURL + "/v1/jobs/next"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	if waitSeconds > 0 {
		req.Header.Set("X-Eq-Long-Poll-Seconds", fmt.Sprintf("%d", waitSeconds))
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent {
		return nil, nil
	}
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("complete: fetchNext HTTP %d: %s", resp.StatusCode, string(body))
	}
	var job PendingJob
	if err := json.Unmarshal(body, &job); err != nil {
		return nil, err
	}
	return &job, nil
}

// Heartbeat extends the lease on an in-flight job.
func (c *Client) Heartbeat(ctx context.Context, apiKey, jobID string) error {
	url := c.BaseURL + "/v1/jobs/" + jobID + "/heartbeat"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		body, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("complete: heartbeat HTTP %d: %s", resp.StatusCode, string(body))
	}
	return nil
}

// DeliverResult posts a successful completion with the attestation
// envelope and a per-completion signature placeholder. In the desktop
// app the signature would be an App Attest assertion; the CLI sends
// a placeholder marker so the server-side verifier can route this
// submission through the lower-tier verification path.
func (c *Client) DeliverResult(
	ctx context.Context,
	apiKey, jobID string,
	envelopeBytes []byte,
	signaturePlaceholder []byte,
	responseJSON []byte,
) error {
	url := c.BaseURL + "/v1/jobs/" + jobID + "/result"
	// Field name is `result`, not `response` — the production schema
	// in jobs-routes.ts diverges from the SPEC.md draft; the code
	// wins for the wire.
	payload := map[string]json.RawMessage{
		"result": responseJSON,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Eq-Attestation-Envelope", b64(envelopeBytes))
	req.Header.Set("X-Eq-Attestation-Kind", "cli-v0")
	req.Header.Set("X-Eq-Attestation-Signature", b64(signaturePlaceholder))
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("complete: deliver HTTP %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}

// Release returns a job to pending without completing it. The
// per-specialist binding survives, so the same specialist sees it
// again on the next fetch.
func (c *Client) Release(ctx context.Context, apiKey, jobID, reason string) error {
	url := c.BaseURL + "/v1/jobs/" + jobID + "/release"
	body, _ := json.Marshal(map[string]string{"reason": reason})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("complete: release HTTP %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}

func b64(in []byte) string {
	return base64.StdEncoding.EncodeToString(in)
}
