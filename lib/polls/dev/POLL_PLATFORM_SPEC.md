# Poll Platform Spec

This file specifies the API wire format and platform contract for polls: the request input shape, the response output shape, cost tracking, and the dry-run endpoint. It does not cover the answer-computation algorithm (voting mechanics, early termination, model selection, tally) — those live in [POLL_ALGORITHM_SPEC.md](POLL_ALGORITHM_SPEC.md).

**See also:** Algorithm details: [POLL_ALGORITHM_SPEC.md](POLL_ALGORITHM_SPEC.md) · API/platform contract: this file

---

## 1. Input

- `question` (string). The question or context. Can be short or long; billing is usage-based. Aliases: `prompt` (backward-compat) and `q` (shorthand) are also accepted and resolve to the same field in that precedence order (`question` → `prompt` → `q`).
- `options` (array of 2-10 unique strings, each 1-200 characters). The choices. Alias: `o` (shorthand array).
- `poll` (string, optional shorthand). Combined `"Question? [Option A, Option B, Option C]"` form. When present, `question`/`options` are not required. Format: everything before ` [` is the question; the bracketed comma-separated list is the options.
- `poll_type` (`"fptp"`, default). Determines the tally method.
- `preset` (string, default `"fast_and_cheap"`). Which slice of the model registry to draw from. See POLL_ALGORITHM_SPEC.md §3 Model Selection.
- `model_selection_hint` (string, optional). A natural-language hint describing what kind of models the caller wants. When provided without a preset, an LLM picks the roster dynamically. When a preset is also provided, the preset wins.
- `confidence_threshold` (number 0-1, default `0.95`). How certain the system must be before it stops. Lower values respond faster. Higher values invoke more models before committing.
- `max_cost_usd` (number, default `1.00`). Budget cap. The system stops dispatching once cumulative cost hits this. If tied at the cap, one more model is allowed through to break the tie.
- `visibility` (`"private"` | `"public"`, default `"private"`). Controls whether the result appears in the public recent-feed (`GET /api/results/recent`). Private results are not returned in the feed and are only accessible by result ID.
- `async` (boolean, default `false`). When `true`, returns immediately with HTTP 202 and a `poll_id`; the poll runs in the background and the result can be fetched via `GET /api/results/:poll_id`.

```json
{
  "question": "I have a flaky integration test. Should I fix it, delete it, or skip it for now?",
  "options": ["Fix the test", "Delete the test", "Skip it for now"],
  "preset": "fast",
  "confidence_threshold": 0.8,
  "max_cost_usd": 0.50
}
```

Shorthand equivalents for the same poll:

```json
{ "q": "I have a flaky integration test. Should I fix it, delete it, or skip it for now?",
  "o": ["Fix the test", "Delete the test", "Skip it for now"] }
```

```json
{ "poll": "I have a flaky integration test. Should I fix it, delete it, or skip it for now? [Fix the test, Delete the test, Skip it for now]" }
```

---

## 2. Output

```
status:               "success" | "partial" | "failed"
                      (success = 2+ valid votes, partial = 1, failed = 0)
outcome:              winning option text, "tie", or "no_votes"
poll_type:            "fptp"
winning_option:       option text or null
is_tie:               boolean
confidence_threshold: 0.95
max_cost_usd:         1.00
early_terminated:     true
termination_reason:   "mathematical_lock" | "confidence" | "budget" | "roster_exhausted"
tally:                { "Fix the test": 47, "Delete the test": 12, "Skip it for now": 3 }
votes:                [
                        {
                          model_id:       "anthropic/claude-sonnet-4"
                          success:        true
                          chosen_option:  "Fix the test" or null
                          latency_ms:     1200
                          estimated_cost: 0.004
                          error:          null
                        },
                        ...
                      ]
models_requested:     200
models_succeeded:     62
models_failed:        3
models_skipped:       135
timing:               { gather_ms: 8400, total_ms: 9100 }
costs:                { total_estimated_cost: 0.18 }
```

`models_skipped` = models never invoked due to early termination. `models_succeeded + models_failed + models_skipped = models_requested`.

---

## 3. Cost Tracking

Each vote records input and output token counts. Cost is estimated at a flat rate ($0.003/1k input, $0.015/1k output) and summed across all models actually invoked. Early termination means the caller pays only for the models needed to reach a decision, not the full roster. The total feeds Stripe usage metering.

---

## 4. Dry-Run Endpoint

`POST /api/poll/dry-run` validates a poll payload and returns cost/latency estimates **without** dispatching any LLM calls. No credits are consumed.

Auth: **optional** — anonymous callers may use this endpoint freely, consistent with `POST /api/poll`'s free-poll path. Authenticated callers are also accepted.

The request body is the same shape as `POST /api/poll`. The response:

```json
{
  "dry_run": true,
  "valid": true,
  "errors": [],
  "estimates": {
    "preset": "fast_and_cheap",
    "total_models": 30,
    "estimated_models_invoked": 15,
    "estimated_cost_usd": 0.0405,
    "max_cost_usd": 0.081,
    "estimated_latency_ms": 15000
  }
}
```

`valid` is `false` and `errors` is non-empty when the payload fails input validation; in that case `estimates` still reflects the requested preset's size so callers can understand the cost ceiling even for a rejected request.
