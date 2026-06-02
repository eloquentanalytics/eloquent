# Poll Spec

EloquentPoll lets callers pose a question with discrete options to a large roster of AI models and get back a winner. It is usable through an MCP server, a REST API, a web dashboard, and a CLI. Both AI agents and humans use it, but the feature set is designed around what agents need: fast decisions, multiple interfaces and payment methods (Stripe, x402), tool-based voting, and automatic early termination so you don't burn through 200 models when 30 already agree.

A poll fans out a question to a randomized roster of models. Each model votes by selecting a tool corresponding to its chosen option. An arbiter watches votes as they arrive and cuts the poll short once the outcome is locked or a confidence threshold is crossed. The caller gets back the winning option.

---

## 1. Input Shape

A poll accepts:

- `question` (string, no hard length limit). The question or context the caller wants models to weigh in on. Can be a short sentence or a long document. Billing is usage-based, so a 1M token question just costs proportionally more per model invoked.
- `options` (array of 2-10 unique strings, each 1-200 characters). The choices.
- `poll_type` (`"fptp"`, default)
- `preset` (string, default `"broad"`). Describes the kind of models the caller wants feedback from. `"broad"` gets a wide cross-section, `"fast"` gets cheap quick models, `"strong"` gets frontier-only.
- `confidence_threshold` (number between 0 and 1, default `0.95`). How sure the system needs to be before it stops polling and returns a winner. Lower values respond faster but with less certainty. Higher values burn more of the roster before committing.
- `max_cost_usd` (number, optional, default `1.00`). Maximum amount to spend on this poll. The arbiter will stop dispatching new batches once cumulative cost hits this cap. If the poll is tied at the budget limit, the arbiter allows one more model through to try to break the tie.

Example:

```json
{
  "question": "I have a flaky integration test. Should I fix it, delete it, or skip it for now?",
  "options": ["Fix the test", "Delete the test", "Skip it for now"],
  "preset": "fast",
  "confidence_threshold": 0.8,
  "max_cost_usd": 0.50
}
```

The caller gets back the winning option text.

---

## 2. How Models Vote

Models vote by calling a single tool named `vote`. The tool has one required string parameter, `choice`, which must be the text of the chosen option (or a short alias for it). The string is capped at 200 characters.

For a poll with options ["Fix the test", "Delete the test", "Skip it for now"], the tool schema is:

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

Each model receives the question as context and must call exactly one `vote` tool. The `choice` value in the tool arguments IS the vote. There is no free-form response parsing or fuzzy matching. If a model fails to call the tool (returns plain text instead), the vote is recorded as `null`.

The system message:

```
You are a poll voter. Read the question carefully and vote for
the option you believe is most correct by calling the corresponding
vote tool. Call exactly one tool.
```

The user message contains the question text. The options are surfaced via the tool schema as the allowed enum values for `choice`.

dialai's `callLlmWithTools` handles the tool-calling protocol. `buildToolsFromTransitions` converts the DIAL machine's transitions into OpenAI-compatible tool definitions automatically, including the `choice` parameter schema.

---

## 3. DIAL Integration

The poll system uses `dialai` for model invocation, vote collection, and early termination. Each poll option is a transition in the DIAL machine, each model is a proposer that votes by selecting a transition, and a custom arbiter watches the incoming proposals and decides when the outcome is settled.

### Machine definition

The app defines a single shared 2-state machine with a single transition representing the `vote` tool. Every poll creates a new session on this machine; the machine definition itself is not recreated per poll.

```
pending --  vote  --> resolved
```

All transitions lead to the `resolved` goal state. The machine is static:

```typescript
{
  machineName: "eloquentpolls",
  initialState: "pending",
  goalState: "resolved",
  states: {
    pending: {
      prompt: "Vote on the poll question by calling the vote tool with your chosen option.",
      transitions: {
        vote: {
          target: "resolved",
          description: "Cast a vote for one of the provided options",
          parameters: {
            type: "object",
            properties: {
              choice: {
                type: "string",
                maxLength: 200,
                description: "Your chosen option text (must match one of the provided options)",
              },
            },
            required: ["choice"],
          },
        },
      },
    },
    resolved: {},
  },
}
```

Per poll, the options list is passed via `metaJson` on `createSession`, and the proposer strategy builds a `vote` tool definition whose `choice` enum is dynamically populated from that list. The machine stays static; only sessions and tools change per poll.

### Proposers

Each model in the roster is registered as a DIAL proposer with a unique ID scoped to the poll session. The proposer's strategy function calls `callLlmWithTools` with the `vote` transition presented as a tool. The model selects the `vote` tool and supplies a `choice` argument, and the strategy returns:

- `transitionName` set to `"vote"`
- `toState` set to `"resolved"`
- `reasoning` containing any text the model produced alongside the tool call
- `metaJson.choice` set to the chosen option string (taken from the tool arguments)

If the model does not call a tool (`NoToolCallError`), the proposer catches the error and submits a proposal with `transitionName` set to `"vote"` and `reasoning` set to the raw text. The vote is treated as null during tallying because the `metaJson` on the proposal records `toolCallFailed: true`.

### Arbiter and early termination

This is the part that makes polls cheap. Without early termination, every poll would burn through the entire roster. The arbiter's job is to stop as soon as the answer is clear.

A custom arbiter is registered for each poll. It receives all proposals submitted so far via `ctx.proposals` and the poll's configuration via `ctx.metaJson` (which includes `confidence_threshold`, `max_cost_usd`, `total_models`, and the list of `options`).

The arbiter checks three conditions:

**Mathematical certainty.** The leading option's margin over every other option exceeds the number of remaining models. Even if every remaining model voted for a single trailing option, the leader would still win.

```
remaining = total_models - proposals.length
leader_votes = votes for the leading option

For each other option X:
  if (leader_votes - X_votes <= remaining) => NOT locked

If no option can catch the leader => terminate (mathematical lock)
```

Example: 100 votes for "Fix the test", 1 for "Delete the test", 5 models remaining. The gap is 99, remaining is 5. Even if all 5 vote "Delete", it's 100 vs 6. Done.

**Confidence threshold.** Even without mathematical certainty, the poll can terminate if the worst-case share for the leader exceeds the configured threshold. The worst case assumes all remaining models vote for the runner-up:

```
votes_cast = proposals with a valid vote (not null, not failed)
remaining  = total_models - proposals.length

worst_case_leader_share = leader_votes / (votes_cast + remaining)

if (worst_case_leader_share > confidence_threshold) => terminate
```

**Budget cap.** The cumulative cost of all proposals so far has reached or exceeded `max_cost_usd`. The arbiter tallies the current votes and returns the leader as the winner. One exception: if the poll is currently tied, the arbiter allows one more model through to try to break the tie before committing to a tie result.

```
cumulative_cost = sum of estimated_cost across all proposals
if (cumulative_cost >= max_cost_usd AND NOT currently_tied) => terminate (budget)
if (cumulative_cost >= max_cost_usd AND currently_tied)     => allow one more, then terminate
```

When the arbiter decides the outcome is settled (by any of the three conditions), it returns `{ consensusReached: true, winningProposalId, reasoning }`. The winning proposal ID points to the first proposal that voted for the leading option. Otherwise it returns `{ consensusReached: false, reasoning }` with a summary of the current tally and how many models remain.

### Execution flow

The roster is shuffled randomly per poll. Models are dispatched in batches, not all at once, so the arbiter can cut things short:

1. Build the machine from the poll's options
2. Create a DIAL session with `metaJson` containing the question, options, `confidence_threshold`, `max_cost_usd`, and `total_models`
3. Shuffle the roster
4. Register all models as proposers (unique IDs per session)
5. Register the early-termination arbiter
6. Submit the next batch of proposals concurrently (batch size configurable, default 10)
7. Call `submitArbitration`
8. If `consensusReached` is true, stop. Return the winner.
9. If `consensusReached` is false, go to step 6 with the next batch.
10. If the roster is exhausted without early termination, compute the final tally from all collected proposals.

The arbiter sees all proposals across all completed batches, not just the current one.

### What DIAL provides

- `callLlmWithTools` and `buildToolsFromTransitions` for tool-based voting
- `createSession` for proposal tracking and cost aggregation
- `registerProposer` with custom strategy functions per model
- `submitProposal` to invoke each model and record its vote
- `registerArbiter` with a custom early-termination strategy
- `submitArbitration` to check whether the poll can terminate
- `NoToolCallError` for detecting models that fail to use tool calling

### What DIAL does not provide (for polls)

Polls do not use alignment tracking, progressive collapse, or exemplar corpora. The arbiter's early termination is per-poll logic, not a learned behavior across polls. Each poll is independent.

### Cost tracking

Each proposal records `numInputTokens` and `numOutputTokens`. The poll system estimates cost using a flat rate ($0.003/1k input, $0.015/1k output) and sums across all models that were actually invoked, not the full roster. Early termination saves real money. This total is used for Stripe metering.

---

## 4. Tally

### 4.1 FPTP (First Past the Post)

1. Initialize a counter at 0 for each option
2. For each proposal with a valid vote (transition name is `"vote"`, `toolCallFailed` is not set, and `metaJson.choice` matches one of the options), increment the corresponding option's counter
3. Find the maximum vote count
4. If exactly one option has the max count, that option wins (`winning_option = option text`)
5. If multiple options tie for the max count, `is_tie = true`, `winning_option = null`
6. If no valid votes (max count is 0), `winning_option = null`, `is_tie = false`

The vote for each proposal is taken directly from `proposal.metaJson.choice`. The `choice` string is validated against the options list and capped at 200 characters by the tool schema. No fuzzy text matching is needed.

### 4.2 Future Poll Types

The tally layer dispatches by `poll_type`. Adding a new type requires a new tally function, different tool schemas, and updated arbiter termination logic.

Candidates:

- Ranked Choice. Models rank all options; iterative elimination of the lowest-ranked. Tool schema would use a single `rank-options` tool with an ordered list parameter.
- Approval. Models approve or reject each option independently; most approvals wins.
- Score. Models assign a numeric score to each option via tool parameters; highest average wins.

---

## 5. Model Roster

Presets describe the kind of models the caller wants feedback from. Each preset maps to a large list of models drawn from multiple providers. The caller picks the preset that matches their needs; the system handles the rest.

| Preset | Approximate size | What the caller is asking for |
|--------|-----------------|-------------------------------|
| `broad` (default) | 50-100+ models | A wide cross-section. Frontier and mid-tier models from Anthropic, OpenAI, Google, Meta, Mistral, Cohere, and others. Good default for most decisions. |
| `fast` | 30-50 models | Quick, cheap feedback. Smaller and distilled models. Use when speed matters more than depth. |
| `strong` | 20-40 models | Heavyweight opinions only. Frontier models. Higher cost per vote but the models individually carry more weight. |

All models are called via OpenRouter.

The roster is large because diversity is the signal. Three models from three providers can share biases. Dozens of models from many families produce a vote distribution that's harder to game and more representative. The caller does not pay for the full roster on every poll. The confidence threshold controls how deep into the list the system goes. A clear consensus (40 out of 50 agree) terminates after a few batches. A close call burns more of the roster before the arbiter commits.

### Roster design principles

- Every roster includes models from at least 5 distinct providers
- The roster is shuffled randomly per poll to prevent ordering bias across batches
- Models that consistently fail (network errors, tool-calling failures) are dropped from future polls without changing the roster definition
- The default batch size (10) balances latency against wasted inference on polls that terminate early

---

## 6. Output Shape

A completed poll produces:

```
status:               "success" | "partial" | "failed"
                      (success = 2+ models voted, partial = 1, failed = 0)
outcome:              winning option text, "tie", or "no_votes"
poll_type:            "fptp"
winning_option:       option text or null
is_tie:               boolean
confidence_threshold: 0.95
max_cost_usd:        1.00
early_terminated:     true
termination_reason:  "mathematical_lock" | "confidence" | "budget" | "roster_exhausted"
tally:                { "Fix the test": 47, "Delete the test": 12, "Skip it for now": 3 }
votes:                [
                        {
                          model_id:       "anthropic/claude-sonnet-4"
                          success:        true
                          chosen_option:  "Fix the test" or null
                          transition:     "vote-fix-the-test"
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

`models_skipped` reflects how many models were never invoked due to early termination. The sum `models_succeeded + models_failed + models_skipped` equals `models_requested`.

Most callers only care about `winning_option` (or `is_tie`). The rest is useful for billing, debugging close calls, and reviewing vote distributions in the dashboard.

This output shape is consumed by the API routes, MCP tools, CLI, and web dashboard. The interfaces are defined in SPEC.md.
