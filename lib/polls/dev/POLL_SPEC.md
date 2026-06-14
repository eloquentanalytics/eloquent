# Poll Spec

A poll fans out a question with discrete options to a roster of AI models and returns a winner. Each model votes by calling a tool. Early termination stops the poll as soon as the outcome is clear so you don't burn through the full roster when the first batch already agrees.

---

## 1. Input

- `question` (string). The question or context. Can be short or long; billing is usage-based. Aliases: `prompt` (backward-compat) and `q` (shorthand) are also accepted and resolve to the same field in that precedence order (`question` → `prompt` → `q`).
- `options` (array of 2-10 unique strings, each 1-200 characters). The choices. Alias: `o` (shorthand array).
- `poll` (string, optional shorthand). Combined `"Question? [Option A, Option B, Option C]"` form. When present, `question`/`options` are not required. Format: everything before ` [` is the question; the bracketed comma-separated list is the options.
- `poll_type` (`"fptp"`, default). Determines the tally method.
- `preset` (string, default `"fast_and_cheap"`). Which slice of the model registry to draw from. See Section 4.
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

## 2. Voting

Each model receives an OpenAI-compatible chat completion request with a single tool named `vote`. The tool has one required parameter, `choice`, whose enum is the poll's options list.

```json
{
  "name": "vote",
  "description": "Cast a vote for one of the provided options",
  "parameters": {
    "type": "object",
    "properties": {
      "choice": {
        "type": "string",
        "maxLength": 200,
        "description": "Your chosen option text",
        "enum": ["Fix the test", "Delete the test", "Skip it for now"]
      }
    },
    "required": ["choice"]
  }
}
```

The model must call exactly one tool. The `choice` value in the tool arguments is the vote. No free-form response parsing or fuzzy matching. If a model fails to call the tool, the vote is recorded as `null`.

Inference is delegated to the **jobs** service (formerly `complete`) via its queue endpoint (`JOBS_BASE_URL/v1/queue`). The jobs service routes completions through a LiteLLM proxy. Polls does not call LLM providers directly.

---

## 3. Early Termination

Models are dispatched in batches (default 10). After each batch, three termination checks run:

**Mathematical lock.** The leader's margin over every other option exceeds the number of remaining models. Even if every remaining model voted for a trailing option, the leader still wins.

```
remaining = total_models - votes_collected
For each option X != leader:
  if (leader_votes - X_votes <= remaining) => NOT locked
If no option can catch the leader => terminate
```

**Confidence threshold.** The leader's worst-case share (assuming all remaining models vote for the runner-up) exceeds `confidence_threshold`.

```
worst_case_leader_share = leader_votes / (valid_votes + remaining)
if (worst_case_leader_share > confidence_threshold) => terminate
```

**Budget cap.** Cumulative estimated cost >= `max_cost_usd`. If currently tied and models remain, one more is allowed through to break the tie.

---

## 4. Model Selection

Models come from the registry served by the **jobs** service (`JOBS_BASE_URL/v1/models`). Two selection paths:

**Preset path.** A preset name maps to deterministic filter criteria (use case, quality tier, cost cap, latency, license) applied against the registry. Models are filtered, deduplicated (cheapest route to each canonical model), ranked, diversified by architecture group (max one per group), and capped at the preset's target size.

| Preset | Target size | Selection criteria |
|--------|------------|-------------------|
| `fast_and_cheap` (default) | 30 | Budget generalists, ranked by cost |
| `broad` | 100 | Broadest generalist coverage, ranked by intelligence |
| `fast` | 50 | Cheap generalists, ranked by latency |
| `strong` | 40 | Frontier-tier generalists, ranked by intelligence |
| `frontier` | 40 | All frontier-quality models |
| `efficient` | 50 | All efficient-tier models, ranked by cost |
| `budget` | 50 | All models under $1/M blended |
| `generalist` | 100 | All generalist models, ranked by intelligence |
| `code` | 30 | Coding-specialized models |
| `open_weight` | 50 | Open-weight models only |
| `multimodal` | 50 | All multimodal models |
| `frontier_generalist` | 40 | Best general-purpose models |
| `efficient_generalist` | 30 | Cost-effective generalists |
| `open_code` | 20 | Open-weight coding models |
| `long_context_generalist` | 30 | 128k+ context generalists |
| `multimodal_frontier` | 20 | Top-tier multimodal models |

**LLM-assisted path.** When `model_selection_hint` is provided without a preset, a small selector model analyzes the question and hint, then returns structured criteria (tags, cost caps, context minimums, publisher preferences, architecture diversity). Those criteria feed the same filter pipeline as presets.

The roster is shuffled randomly per poll to prevent ordering bias across batches.

---

## 5. Tally (FPTP)

1. Initialize a counter at 0 for each option
2. For each valid vote (`choice` matches an option), increment that option's counter
3. If exactly one option has the max count, it wins
4. If multiple options tie for the max, `is_tie = true`, `winning_option = null`
5. If no valid votes, `winning_option = null`, `is_tie = false`

The tally layer dispatches by `poll_type`. Only FPTP is implemented.

---

## 6. Output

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

## 7. Cost Tracking

Each vote records input and output token counts. Cost is estimated at a flat rate ($0.003/1k input, $0.015/1k output) and summed across all models actually invoked. Early termination means the caller pays only for the models needed to reach a decision, not the full roster. The total feeds Stripe usage metering.

---

## 8. Dry-Run Endpoint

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
