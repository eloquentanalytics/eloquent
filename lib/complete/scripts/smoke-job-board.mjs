#!/usr/bin/env node
/**
 * Post a job, claim it from a synthetic worker, post a result, fetch
 * the result. Exits 0 on success, non-zero on any step's failure.
 *
 * Usage:
 *   ELOQUENT_API_KEY=eqk-... \
 *   COMPLETE_BASE_URL=https://complete.eloquentanalytics.com \
 *     node lib/complete/scripts/smoke-job-board.mjs
 *
 * Or via npm (from lib/complete):
 *   npm run smoke
 */

import { randomUUID } from "node:crypto";
import { CompleteWorker } from "../dist/src/worker-sdk.js";

const BASE = (process.env.COMPLETE_BASE_URL ?? "http://localhost:3000").replace(
  /\/$/,
  "",
);
const KEY = process.env.ELOQUENT_API_KEY;
if (!KEY) {
  console.error("ELOQUENT_API_KEY is required");
  process.exit(2);
}

const WORKER_ID = process.env.SMOKE_WORKER_ID ?? randomUUID();

const authHeaders = {
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
};

function step(name) {
  process.stdout.write(`→ ${name} … `);
  return {
    ok(extra) {
      console.log(`ok${extra ? `  (${extra})` : ""}`);
    },
    fail(err) {
      console.error(`FAIL  ${err}`);
      process.exit(1);
    },
  };
}

// 1. Health
{
  const s = step("GET /health");
  try {
    const res = await fetch(`${BASE}/health`);
    const body = await res.json();
    if (res.status !== 200 || body.status !== "ok") {
      s.fail(`status=${res.status} body=${JSON.stringify(body)}`);
    }
    s.ok(`db=${body.db}`);
  } catch (e) {
    s.fail(String(e));
  }
}

// 2. Submit an async job
let jobId;
{
  const s = step("POST /v1/jobs");
  try {
    const res = await fetch(`${BASE}/v1/jobs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "smoke-model",
        messages: [
          { role: "user", content: "smoke test — return a fixed string" },
        ],
      }),
    });
    if (res.status !== 202) {
      s.fail(`status=${res.status} body=${await res.text()}`);
    }
    const body = await res.json();
    if (body.object !== "chat.completion.pending") {
      s.fail(`unexpected envelope: ${JSON.stringify(body)}`);
    }
    jobId = body.id;
    s.ok(`job_id=${jobId}`);
  } catch (e) {
    s.fail(String(e));
  }
}

// 3. Status (should be 'pending')
{
  const s = step(`GET /v1/jobs/${jobId}`);
  try {
    const res = await fetch(`${BASE}/v1/jobs/${jobId}`, {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    if (res.status !== 200) s.fail(`status=${res.status}`);
    const body = await res.json();
    if (body.status !== "pending") s.fail(`status=${body.status}`);
    s.ok(`status=${body.status}`);
  } catch (e) {
    s.fail(String(e));
  }
}

// 4. Spin up a synthetic worker that claims the job and posts a fixed result.
const worker = new CompleteWorker({
  baseUrl: BASE,
  apiKey: KEY,
  workerSpecialistId: WORKER_ID,
  idlePollMs: 250,
  heartbeatIntervalMs: 5000,
});

{
  const s = step("worker claim + deliver");
  try {
    const job = await worker.claim();
    if (!job) s.fail("queue was empty — submitted job not visible to claim");
    if (job.id !== jobId) s.fail(`claimed unexpected job ${job.id}`);
    await worker.deliverResult(job.id, job.claim_epoch, {
      id: `chatcmpl-smoke-${jobId}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "smoke-model",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: "smoke OK" },
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    s.ok(`claim_epoch=${job.claim_epoch}`);
  } catch (e) {
    s.fail(String(e));
  }
}

// 5. Fetch the finished body
{
  const s = step(`GET /v1/jobs/${jobId}/result`);
  try {
    const res = await fetch(`${BASE}/v1/jobs/${jobId}/result`, {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    if (res.status !== 200) s.fail(`status=${res.status} body=${await res.text()}`);
    const body = await res.json();
    if (
      body?.choices?.[0]?.message?.content !== "smoke OK"
    ) {
      s.fail(`unexpected result: ${JSON.stringify(body)}`);
    }
    s.ok(`message=${body.choices[0].message.content}`);
  } catch (e) {
    s.fail(String(e));
  }
}

console.log(
  "\nALL GREEN — submit → claim → deliver → fetch round-trip verified",
);
process.exit(0);
