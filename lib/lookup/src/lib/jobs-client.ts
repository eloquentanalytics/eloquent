export interface JobsCallInput {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  requestId?: string;
}

export interface JobsCallOutput {
  content: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** Provider-reported model id (may differ from the requested alias). */
  modelReported: string | null;
}

export interface JobsClient {
  chat(input: JobsCallInput): Promise<JobsCallOutput>;
}

export interface JobsClientOptions {
  baseUrl: string;
  apiKey: string;
  /**
   * Specialist UUID stamped on every chat-completions call. The jobs
   * service's `/v1/chat/completions` Zod schema requires `specialist_id`
   * (the worker-specialist binding from lib/jobs/spec/SPEC.md §5.3.2).
   * For lookup's service-to-service calls, the droplet ships
   * `MASTER_CALLER_SPECIALIST_ID` for this purpose.
   */
  specialistId: string;
  fetchImpl?: typeof fetch;
}

/**
 * Thin OpenAI-compatible client for the `jobs` service. The lookup service
 * only ever issues plain text chat completions (no tools, no streaming);
 * keeping the client narrow lets the contract here stay small.
 */
export function createJobsClient(opts: JobsClientOptions): JobsClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const endpoint = `${opts.baseUrl.replace(/\/$/, "")}/v1/chat/completions`;

  return {
    async chat(input) {
      const startedAt = Date.now();
      const headers: Record<string, string> = {
        "content-type": "application/json",
        authorization: `Bearer ${opts.apiKey}`,
      };
      if (input.requestId) headers["x-request-id"] = input.requestId;

      const body = {
        specialist_id: opts.specialistId,
        model: input.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt },
        ],
      };

      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      const latencyMs = Date.now() - startedAt;

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`jobs returned ${res.status}: ${text.slice(0, 500)}`);
      }
      const json = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = json.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length === 0) {
        throw new Error("jobs returned an empty content");
      }
      return {
        content,
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        latencyMs,
        modelReported: json.model ?? null,
      };
    },
  };
}
