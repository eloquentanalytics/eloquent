/**
 * Minimal worker SDK for the spec §5.4–§5.7 pull surface.
 *
 *   const worker = new CompleteWorker({
 *     baseUrl: "https://complete.eloquentanalytics.com",
 *     apiKey: process.env.ELOQUENT_API_KEY!,
 *     workerSpecialistId: "<uuid>",
 *   });
 *
 *   await worker.runForever(async (job) => {
 *     // job.id, job.claim_epoch, job.request (OpenAI Chat Completions
 *     // request body), job.claim_expires_at
 *     return openaiShapedResponse;
 *   });
 *
 * The SDK is OpenAI-compatible-response-agnostic: it returns whatever
 * shape the caller produces. The service's POST /v1/jobs/{id}/result
 * route validates that shape on receive.
 *
 * Heartbeat policy: half the claim window. If JOB_CLAIM_WINDOW_MS is
 * 30s (server default), the SDK heartbeats every 15s. The handler
 * timeout is the full window — workers that exceed it lose the
 * lease via the fencing-token mismatch on the next state-change.
 */

export interface ClaimedJob {
  id: string;
  claim_epoch: number;
  claim_expires_at: string;
  request: Record<string, unknown>;
  deadline_at: string;
}

export interface CompleteWorkerOptions {
  baseUrl: string;
  apiKey: string;
  workerSpecialistId: string;
  /** Poll interval when the queue is empty (ms). Default 2000. */
  idlePollMs?: number;
  /** Heartbeat interval (ms). Should be ~half the server's claim window. */
  heartbeatIntervalMs?: number;
  /** Optional `fetch` override for testing. Defaults to global fetch. */
  fetch?: typeof fetch;
  /** Optional logger; defaults to console.* */
  logger?: {
    info: (obj: Record<string, unknown>, msg?: string) => void;
    error: (obj: Record<string, unknown>, msg?: string) => void;
  };
}

export interface WorkerHandler {
  (job: ClaimedJob): Promise<Record<string, unknown>>;
}

export class CompleteWorker {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly workerSpecialistId: string;
  private readonly idlePollMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: NonNullable<CompleteWorkerOptions["logger"]>;
  private stopped = false;

  constructor(opts: CompleteWorkerOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.apiKey = opts.apiKey;
    this.workerSpecialistId = opts.workerSpecialistId;
    this.idlePollMs = opts.idlePollMs ?? 2000;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.logger = opts.logger ?? {
      info: (obj, msg) => console.log(JSON.stringify({ ...obj, msg })),
      error: (obj, msg) => console.error(JSON.stringify({ ...obj, msg })),
    };
  }

  /**
   * Claim the next pending job. Returns null when the queue is empty.
   */
  async claim(): Promise<ClaimedJob | null> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/claim`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({ claim_specialist_id: this.workerSpecialistId }),
    });
    if (res.status === 204) return null;
    if (!res.ok) {
      throw new Error(`claim failed: ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as ClaimedJob;
  }

  /**
   * Extend the lease. Returns the new claim_expires_at, or throws on
   * a stale fencing token (the worker has lost the claim).
   */
  async heartbeat(
    jobId: string,
    claimEpoch: number,
  ): Promise<{ claim_expires_at: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/jobs/${jobId}/heartbeat`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify({
          claim_specialist_id: this.workerSpecialistId,
          claim_epoch: claimEpoch,
        }),
      },
    );
    if (res.status === 409) {
      throw new StaleFencingTokenError(jobId, claimEpoch);
    }
    if (!res.ok) {
      throw new Error(`heartbeat failed: ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as { claim_expires_at: string };
  }

  /**
   * Deliver a finished result. Pass an OpenAI-shaped response body.
   */
  async deliverResult(
    jobId: string,
    claimEpoch: number,
    result: Record<string, unknown>,
  ): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/${jobId}/result`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({
        claim_specialist_id: this.workerSpecialistId,
        claim_epoch: claimEpoch,
        result,
      }),
    });
    if (res.status === 409) {
      throw new StaleFencingTokenError(jobId, claimEpoch);
    }
    if (!res.ok) {
      throw new Error(`deliver result failed: ${res.status} ${await res.text()}`);
    }
  }

  /**
   * Deliver a worker-side error. `error` should be an OpenAI-shaped
   * error envelope: { error: { type, message, ... } }.
   */
  async deliverError(
    jobId: string,
    claimEpoch: number,
    error: Record<string, unknown>,
  ): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/${jobId}/result`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({
        claim_specialist_id: this.workerSpecialistId,
        claim_epoch: claimEpoch,
        error,
      }),
    });
    if (res.status === 409) {
      throw new StaleFencingTokenError(jobId, claimEpoch);
    }
    if (!res.ok) {
      throw new Error(`deliver error failed: ${res.status} ${await res.text()}`);
    }
  }

  /**
   * Voluntarily abandon a claim and return it to 'pending'. Use this
   * on graceful shutdown so the sweeper doesn't have to wait the full
   * lease window.
   */
  async release(jobId: string, claimEpoch: number, reason: string): Promise<void> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/jobs/${jobId}/release`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify({
          claim_specialist_id: this.workerSpecialistId,
          claim_epoch: claimEpoch,
          reason,
        }),
      },
    );
    if (res.status === 409) {
      // Already gone; not a hard error.
      return;
    }
    if (!res.ok) {
      throw new Error(`release failed: ${res.status} ${await res.text()}`);
    }
  }

  /**
   * Run the handler once: claim, heartbeat-while-running, deliver.
   * Returns true if a job was handled, false if the queue was empty.
   * Errors from the handler are forwarded as a 'failed' delivery; the
   * function does NOT re-throw them.
   */
  async runOnce(handler: WorkerHandler): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;

    const stopHeartbeat = this.startHeartbeat(job);
    try {
      const result = await handler(job);
      await this.deliverResult(job.id, job.claim_epoch, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "worker error";
      await this.deliverError(job.id, job.claim_epoch, {
        error: { type: "worker_error", message },
      }).catch((e) => {
        this.logger.error(
          { job_id: job.id, err: String(e) },
          "deliverError also failed",
        );
      });
    } finally {
      stopHeartbeat();
    }
    return true;
  }

  /**
   * Loop forever: claim → run → deliver, then claim again. Sleeps
   * `idlePollMs` between empty claims. Call `stop()` to break out at
   * the next idle boundary.
   */
  async runForever(handler: WorkerHandler): Promise<void> {
    while (!this.stopped) {
      try {
        const handled = await this.runOnce(handler);
        if (!handled) {
          await this.sleep(this.idlePollMs);
        }
      } catch (err) {
        this.logger.error(
          { err: String(err) },
          "worker loop iteration threw — backing off",
        );
        await this.sleep(this.idlePollMs);
      }
    }
  }

  stop(): void {
    this.stopped = true;
  }

  private startHeartbeat(job: ClaimedJob): () => void {
    const handle = setInterval(async () => {
      try {
        await this.heartbeat(job.id, job.claim_epoch);
      } catch (err) {
        this.logger.error(
          { job_id: job.id, claim_epoch: job.claim_epoch, err: String(err) },
          "heartbeat failed — worker may have lost the lease",
        );
      }
    }, this.heartbeatIntervalMs);
    return () => clearInterval(handle);
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }
}

export class StaleFencingTokenError extends Error {
  readonly jobId: string;
  readonly claimEpoch: number;
  constructor(jobId: string, claimEpoch: number) {
    super(`Stale fencing token for job ${jobId} @ epoch ${claimEpoch}`);
    this.name = "StaleFencingTokenError";
    this.jobId = jobId;
    this.claimEpoch = claimEpoch;
  }
}
