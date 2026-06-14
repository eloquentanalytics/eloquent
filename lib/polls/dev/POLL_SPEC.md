# Poll Spec

A poll fans out a question with discrete options to a roster of AI models and returns a winner. Each model votes by calling a tool. Early termination stops the poll as soon as the outcome is clear so you don't burn through the full roster when the first batch already agrees.

This file is an index. The full specification is split into two documents:

- **[POLL_ALGORITHM_SPEC.md](POLL_ALGORITHM_SPEC.md)** — the answer-computation algorithm: how votes are cast (§1 Voting), how early termination works (§2 Early Termination), how models are selected (§3 Model Selection), and how votes are tallied (§4 Tally/FPTP).
- **[POLL_PLATFORM_SPEC.md](POLL_PLATFORM_SPEC.md)** — the API wire format and platform contract: the request input shape (§1 Input), the response output shape (§2 Output), cost tracking (§3 Cost Tracking), and the dry-run endpoint (§4 Dry-Run Endpoint).
