/**
 * Minimal worker SDK for the spec §5.4–§5.7 pull surface, after the
 * task-42 1:1 collapse.
 *
 *   const worker = new CompleteWorker({
 *     baseUrl: "https://complete.eloquentanalytics.com",
 *     apiKey: process.env.ELOQUENT_API_KEY!,
 *     workerSpecialistId: "<uuid>",
 *   });
 *
 *   await worker.runForever(async (job) => {
 *     // job.id, job.request (OpenAI Chat Completions request body),
 *     // job.claim_expires_at
 *     return openaiShapedResponse;
 *   });
 *
 * The SDK is OpenAI-compatible-response-agnostic: it returns whatever
 * shape the caller produces. The service's POST /v1/jobs/{id}/result
 * route validates that shape on receive.
 *
 * The worker authenticates as the specialist that owns the rows it is
 * eligible for; the server reads the specialist from the auth context,
 * so the SDK no longer carries it in any request body. There is no
 * fencing token to echo.
 *
 * Heartbeat policy: half the claim window. If JOB_CLAIM_WINDOW_MS is
 * 30s (server default), the SDK heartbeats every 15s.
 */

export interface FetchedJob {
  id: string;
  claim_expires_at: string;
  request: Record<string, unknown>;
  deadline_at: string;
}

export interface CompleteWorkerOptions {
  baseUrl: string;
  apiKey: string;
  /**
   * The worker specialist this SDK instance polls as. The server
   * validates that the bearer key belongs to this specialist; the SDK
   * only uses this for logging and (eventually) for distinguishing
   * multiple in-process workers behind one key.
   */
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
  (job: FetchedJob): Promise<Record<string, unknown>>;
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
   * Fetch the next pending job bound to this worker's specialist.
   * Returns null when the queue is empty.
   */
  async fetchNext(): Promise<FetchedJob | null> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/next`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({}),
    });
    if (res.status === 204) return null;
    if (!res.ok) {
      throw new Error(`fetchNext failed: ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as FetchedJob;
  }

  /**
   * Extend the lease. Returns the new claim_expires_at, or throws on
   * a 409 (the row is bound to a different specialist or is terminal).
   */
  async heartbeat(jobId: string): Promise<{ claim_expires_at: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/jobs/${jobId}/heartbeat`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify({}),
      },
    );
    if (res.status === 409) {
      throw new JobBindingLostError(jobId);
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
    result: Record<string, unknown>,
  ): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/${jobId}/result`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({ result }),
    });
    if (res.status === 409) {
      throw new JobBindingLostError(jobId);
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
    error: Record<string, unknown>,
  ): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/jobs/${jobId}/result`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({ error }),
    });
    if (res.status === 409) {
      throw new JobBindingLostError(jobId);
    }
    if (!res.ok) {
      throw new Error(`deliver error failed: ${res.status} ${await res.text()}`);
    }
  }

  /**
   * Voluntarily abandon the lease and return the row to 'pending'.
   * The row stays bound to this specialist; it will resume on the next
   * `fetchNext`. Use this on graceful shutdown so the sweeper doesn't
   * have to wait the full lease window.
   */
  async release(jobId: string, reason: string): Promise<void> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/jobs/${jobId}/release`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify({ reason }),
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
   * Run the handler once: fetch, heartbeat-while-running, deliver.
   * Returns true if a job was handled, false if the queue was empty.
   * Errors from the handler are forwarded as a 'failed' delivery; the
   * function does NOT re-throw them.
   */
  async runOnce(handler: WorkerHandler): Promise<boolean> {
    const job = await this.fetchNext();
    if (!job) return false;

    const stopHeartbeat = this.startHeartbeat(job);
    try {
      const result = await handler(job);
      await this.deliverResult(job.id, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "worker error";
      await this.deliverError(job.id, {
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
   * Loop forever: fetch → run → deliver, then fetch again. Sleeps
   * `idlePollMs` between empty fetches. Call `stop()` to break out at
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

  private startHeartbeat(job: FetchedJob): () => void {
    const handle = setInterval(async () => {
      try {
        await this.heartbeat(job.id);
      } catch (err) {
        this.logger.error(
          {
            job_id: job.id,
            worker_specialist_id: this.workerSpecialistId,
            err: String(err),
          },
          "heartbeat failed — worker may have lost the binding",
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

/**
 * Thrown when a state-change call against a job returns 409, meaning
 * the row is bound to a different specialist (shouldn't happen for a
 * correctly-configured worker), or the row is already terminal (the
 * caller cancelled or the sweeper expired it).
 */
export class JobBindingLostError extends Error {
  readonly jobId: string;
  constructor(jobId: string) {
    super(`Job ${jobId} is no longer bound to this specialist or is terminal`);
    this.name = "JobBindingLostError";
    this.jobId = jobId;
  }
}
