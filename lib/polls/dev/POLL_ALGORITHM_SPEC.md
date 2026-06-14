# Poll Algorithm Spec

This file specifies the answer-computation algorithm for polls: how votes are cast, how early termination works, how models are selected, and how votes are tallied into a result. It does not cover the API wire format, request/response shapes, or platform concerns — those live in [POLL_PLATFORM_SPEC.md](POLL_PLATFORM_SPEC.md).

**See also:** Algorithm details: this file · API/platform contract: [POLL_PLATFORM_SPEC.md](POLL_PLATFORM_SPEC.md)

---

## 1. Voting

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

## 2. Early Termination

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

## 3. Model Selection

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

## 4. Tally (FPTP)

1. Initialize a counter at 0 for each option
2. For each valid vote (`choice` matches an option), increment that option's counter
3. If exactly one option has the max count, it wins
4. If multiple options tie for the max, `is_tie = true`, `winning_option = null`
5. If no valid votes, `winning_option = null`, `is_tie = false`

The tally layer dispatches by `poll_type`. Only FPTP is implemented.
