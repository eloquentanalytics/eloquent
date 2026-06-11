// Package daemon runs one polling loop per enrollment, dispatches
// inference, builds the attestation envelope, and posts results.
package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/eloquentanalytics/eloquent-pool/internal/attestation"
	"github.com/eloquentanalytics/eloquent-pool/internal/complete"
	"github.com/eloquentanalytics/eloquent-pool/internal/config"
	"github.com/eloquentanalytics/eloquent-pool/internal/runtime"
)

const (
	heartbeatInterval = 15 * time.Second
	longPollSeconds   = 30
	backoffMaxSeconds = 60
)

type Daemon struct {
	Logger   *slog.Logger
	AppVer   string
	AppHash  string

	complete *complete.Client
	ollama   *runtime.OllamaClient

	mu    sync.Mutex
	loops map[string]context.CancelFunc // keyed by enrollment.ID
}

// New constructs a Daemon. `ollamaEndpoint` is either a Unix socket
// path (e.g. "~/Library/.../ollama.sock") or a "host:port" TCP target
// when adopting a system-installed Ollama. Default in v0 is the
// stock Ollama TCP port so existing installs work without
// configuration.
func New(
	logger *slog.Logger,
	completeBaseURL, appVer, appHash, ollamaEndpoint string,
) *Daemon {
	return &Daemon{
		Logger:   logger,
		AppVer:   appVer,
		AppHash:  appHash,
		complete: complete.New(completeBaseURL),
		ollama:   runtime.NewOllamaClient(ollamaEndpoint),
		loops:    make(map[string]context.CancelFunc),
	}
}

// Start kicks off a polling loop for one enrollment. Idempotent: a
// second Start for the same enrollment is a no-op.
func (d *Daemon) Start(ctx context.Context, e config.Enrollment, apiKey string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, exists := d.loops[e.ID]; exists {
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	d.loops[e.ID] = cancel
	go d.run(loopCtx, e, apiKey)
}

// StopAll cancels every loop. Returns after all loops have observed
// the cancellation (best-effort).
func (d *Daemon) StopAll() {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, cancel := range d.loops {
		cancel()
	}
	d.loops = make(map[string]context.CancelFunc)
}

func (d *Daemon) run(ctx context.Context, e config.Enrollment, apiKey string) {
	logger := d.Logger.With("enrollment", e.Handle, "specialist_id", e.SpecialistID)
	backoff := time.Second
	for {
		select {
		case <-ctx.Done():
			logger.Info("polling loop stopped")
			return
		default:
		}

		job, err := d.complete.FetchNext(ctx, apiKey, longPollSeconds)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				return
			}
			logger.Warn("fetchNext failed", "err", err)
			d.sleepBackoff(ctx, &backoff)
			continue
		}
		if job == nil {
			backoff = time.Second
			continue
		}
		backoff = time.Second

		heartbeatCtx, heartbeatCancel := context.WithCancel(ctx)
		go d.heartbeat(heartbeatCtx, apiKey, job.ID, logger)

		if err := d.processJob(ctx, e, apiKey, job, logger); err != nil {
			heartbeatCancel()
			_ = d.complete.Release(ctx, apiKey, job.ID, err.Error())
			logger.Warn("job failed; released", "job", job.ID, "err", err)
			d.sleepBackoff(ctx, &backoff)
			continue
		}
		heartbeatCancel()
	}
}

func (d *Daemon) processJob(
	ctx context.Context,
	e config.Enrollment,
	apiKey string,
	job *complete.PendingJob,
	logger *slog.Logger,
) error {
	logger.Info("job started", "job", job.ID)

	switch e.Mode {
	case "self_hosted":
		// In v0 the catalog and weight-management story isn't ready,
		// so we don't always have a SHA-256 manifest on disk. The
		// envelope's weightsHash falls back to a marker the server
		// can treat as "unverified" and downgrade-tier.
		weightsHash := "unverified"
		if e.WeightsPath != "" {
			if m, err := runtime.VerifyLoadTime(e.WeightsPath); err == nil {
				weightsHash = m.SHA256
			} else {
				logger.Warn("weights verify failed (continuing unverified)", "err", err)
			}
		}
		responseJSON, err := d.dispatchSelfHosted(ctx, e, job)
		if err != nil {
			return fmt.Errorf("inference: %w", err)
		}
		envelope, err := buildEnvelope(d.AppVer, d.AppHash, e, job, weightsHash, responseJSON)
		if err != nil {
			return fmt.Errorf("envelope: %w", err)
		}
		envelopeBytes, err := envelope.CanonicalBytes()
		if err != nil {
			return err
		}
		if err := d.complete.DeliverResult(
			ctx, apiKey, job.ID, envelopeBytes, []byte{}, responseJSON,
		); err != nil {
			return fmt.Errorf("deliver: %w", err)
		}
		logger.Info("job delivered", "job", job.ID)
		return nil

	case "hosted_relay":
		return errors.New("hosted_relay dispatch not implemented in v0")

	default:
		return fmt.Errorf("unknown mode: %s", e.Mode)
	}
}

func (d *Daemon) heartbeat(ctx context.Context, apiKey, jobID string, logger *slog.Logger) {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := d.complete.Heartbeat(ctx, apiKey, jobID); err != nil {
				logger.Warn("heartbeat failed", "job", jobID, "err", err)
				return
			}
		}
	}
}

func (d *Daemon) sleepBackoff(ctx context.Context, backoff *time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(*backoff):
	}
	*backoff *= 2
	if *backoff > time.Duration(backoffMaxSeconds)*time.Second {
		*backoff = time.Duration(backoffMaxSeconds) * time.Second
	}
}

func buildEnvelope(
	appVer, appHash string,
	e config.Enrollment,
	job *complete.PendingJob,
	weightsHash string,
	responseJSON []byte,
) (*attestation.Envelope, error) {
	promptHash, err := attestation.CanonicalJSONSHA256Hex(job.Request)
	if err != nil {
		return nil, err
	}
	outputHash, err := attestation.CanonicalJSONSHA256Hex(responseJSON)
	if err != nil {
		return nil, err
	}
	env := &attestation.Envelope{
		AppVersion:        appVer,
		AppBinaryHash:     appHash,
		RuntimeKind:       attestation.RuntimeOllama,
		RuntimeVersion:    "0.0.1-cli-v0",
		RuntimeBinaryHash: "TODO",
		WeightsHash:       weightsHash,
		ModelID:           e.ModelID,
		SpecialistHandle:  e.Handle,
		JobID:             job.ID,
		PromptHash:        promptHash,
		OutputHash:        outputHash,
		ChallengeNonce:    job.AttestationNonce,
		TimestampMs:       time.Now().UnixMilli(),
		Hardware:          attestation.CurrentHardware(),
	}
	return env, nil
}

// dispatchSelfHosted forwards the OpenAI-shaped job request to the
// local Ollama instance and returns the raw response body. Ollama's
// /v1/chat/completions endpoint returns an OpenAI-shaped completion
// directly, so no shape translation is needed.
//
// The request body is rewritten to use the enrollment's configured
// ModelID — the caller's `model` field is ignored. This keeps the
// pool's lane-routing decision authoritative; a caller cannot
// override the model a participant is registered to serve.
func (d *Daemon) dispatchSelfHosted(
	ctx context.Context,
	e config.Enrollment,
	job *complete.PendingJob,
) ([]byte, error) {
	var req map[string]any
	if err := json.Unmarshal(job.Request, &req); err != nil {
		return nil, fmt.Errorf("request parse: %w", err)
	}
	req["model"] = e.ModelID
	rewritten, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	return d.ollama.ChatCompletion(ctx, rewritten)
}

// OllamaClient exposes the daemon's Ollama client for one-off probes
// (used by `eloquent-pool inference test`).
func (d *Daemon) OllamaClient() *runtime.OllamaClient { return d.ollama }
