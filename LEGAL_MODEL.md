# LEGAL_MODEL.md

How `lib/complete` is allowed to call real LLMs while presenting a
model-agnostic surface upstream.

## Why this document exists

The completion surface we expose to the rest of the system is deliberately
abstract: a consumer asks for a task to be done, not for "Claude" or
"GPT-5" specifically. The router picks. But every completion ultimately
hits a real model behind a real API operated by a real company with real
terms of service. Those terms differ across model classes and they
constrain what we can do with whose key.

This file is the operating rule for which request takes which path, and
the legal logic behind each path. If a new vendor relationship, model
class, or commercial arrangement comes in, it gets added here before it
ships in code.

## The interface is uniform; the lane is invisible

From the caller's perspective every request to `lib/complete` is the
same shape: a task description goes in, a completion comes back. The
caller does not see, choose, or know which lane fulfilled it. A request
served by Llama on Fireworks, the consumer's own GPT-5 key, our shared
Claude account wrapped in a Lane 3 service, or a human specialist
typing in Texas all surface as the same response shape on the same
endpoint. To the consumer it is an API call.

This uniform interface is the load-bearing piece. It is what lets us
mix lanes (and add more later) without breaking anyone upstream, what
lets us substitute fulfillment paths when terms or economics shift, and
what makes the Lane 3 abstraction argument coherent: the model is
genuinely background detail because *nothing about the interface ever
reveals it*. The lanes below describe what happens behind that
interface. Nobody upstream sees them.

## Specialists are first-class

The supply side of `lib/complete` is built around specialists, not
around models. A specialist is an addressable, authenticated entity
that produces completions. **Many specialists is the normal topology,
not the exception.** The system expects dozens, hundreds, and
eventually thousands of registered specialists, each with their own
identity, credentials, and area of competence. The mental model is
agents — independently operated, individually addressable, each with
its own scope of work.

A specialist looks like this:

- A stable **specialist ID** — a handle or slug that survives across
  sessions and is what callers use to address it.
- A **specialist API key** issued by us, which the specialist uses to
  authenticate when pulling work from the queue and submitting
  answers. This key identifies the specialist to `lib/complete`. It is
  not an OpenAI / Anthropic / Together key — those are separate
  concerns that sit inside the specialist's own infrastructure if they
  choose to use any.
- A declared **area of competence** at registration — expertise tags,
  task types, latency commitments, quality history — that the router
  uses to match it to inbound work.
- An implementation that is opaque to us. The specialist may be a
  human with a CLI, a script polling on a home GPU, a hosted-provider
  relay, an autonomous agent stack, or a hybrid. To `lib/complete` it
  presents as a fulfillment endpoint that accepts work and returns
  answers.

A request to `complete` may **address a specific specialist by ID**, or
it may leave the dispatch open and let the router pick from
specialists who qualify. Both shapes are normal. Addressing a
specialist by ID is the Lane 4 shape; leaving it open is the Lane 1
and Lane 3 shape. The same specialist may be eligible for work across
all three pool-served lanes simultaneously.

### Three kinds of "API key" — disambiguation

The word *API key* shows up in three different roles in this system.
The doc keeps them separate because the legal weight differs:

- **Consumer keys to `lib/complete`.** Issued to callers (services
  that consume completions). Identify the consumer for billing and
  authorization.
- **Specialist keys to `lib/complete`.** Issued to pool participants.
  Identify the specialist for queue access, fulfillment authorization,
  and earnings settlement.
- **Third-party vendor keys** (OpenAI, Anthropic, Google, Together,
  Fireworks, etc.). Used either by the consumer (Lane 2 BYOK) or
  inside a specialist's own infrastructure as part of how they
  fulfill. **We never broker third-party keys.** They belong to
  whoever is on the contract with the vendor.

Each specialist is a distinct contractual entity. The agency
relationship is one-to-one: a specialist is registered individually,
has its own contract row, and is settled with individually. A single
human who runs three specialists (one hand-served, one self-hosted
inference, one hosted-provider relay) registers three times and is
contracted three times. Identity-level KYC is shared across their
specialists so the human doesn't re-verify, but the specialist itself
is the unit of dispatch, scoring, and settlement.

## The three lanes

`lib/complete` routes every inbound request into one of four lanes. The
lane is decided by the service that registered the request handler, not
by the caller.

### Lane 1 — Open-weights via aggregating inference providers

**Used for:** requests that can be served by an open-weights model
(Llama, Mixtral, DeepSeek, Qwen, etc.) at acceptable quality.

**How it runs:** routed through an upstream commercial inference
provider — OpenRouter, Together, Fireworks, Groq, Cerebras, DeepInfra,
or similar — using our own paid account. The provider charges us per
token; we charge the consumer per token (or per task) with our margin
baked in.

**Why this is fine:** these providers sell hosted inference of
open-weights models. None of their commercial terms restrict downstream
resale of completions, because that is the entire business model of the
aggregator tier (OpenRouter is itself a reseller of Together, Fireworks,
DeepInfra, etc.). We are their customer; the consumer is ours; the chain
is one we are explicitly invited to build.

**Settlement:** straightforward token markup. We hold the upstream key,
we issue invoices downstream, we keep the spread. No restrictions on
disclosure or branding — we can say "powered by Llama 3" or stay silent.

### Lane 2 — BYOK for closed frontier models

**Used for:** requests that require a closed frontier model
(GPT-5-class, Claude-class, Gemini-class) and where the consumer is
willing to attach their own vendor key.

**How it runs:** the consumer's request to `lib/complete` includes their
own API credential for the upstream vendor. The router forwards the
request to OpenAI / Anthropic / Google under *their* key, streams the
response back, and discards the key when the request lifetime ends. We
never persist the key, never use it for any other request, never charge
the consumer for tokens.

**Why this is fine:** there is no resale of API access. The consumer is
already the vendor's direct customer. We provide routing, orchestration,
observability, the model-agnostic abstraction, retry logic, and the
specialist harness — a SaaS layer whose unit of value is the
infrastructure, not the tokens. Both OpenAI and Anthropic's commercial
terms permit customers to use their key inside tooling they have chosen
to operate.

**Settlement:** flat subscription or per-orchestration fee. We do not
mark up tokens, because we never touched the tokens. The vendor bills
the consumer directly through their existing relationship.

### Lane 3 — Shared keys for high-level services where the model is background detail

**Used for:** named, task-shaped services where the consumer asks for an
outcome (extract these fields, classify this ticket, summarize this
query result, triage this incoming message) and is indifferent to which
model produced it. The model is implementation detail. The product is
the service.

**How it runs:** `lib/complete` calls a closed model under our own paid
commercial account. The completion is wrapped in a substantial
service-level construct — system prompt, retrieval, structured output
schema, validators, post-processing, evals, and a stable task contract.
The consumer receives the structured result, not the raw completion.

**Why this is defensible:** OpenAI's Services Agreement and Anthropic's
Commercial Terms both prohibit reselling API access and both explicitly
permit Customer Applications built on top of the API. The operative line
is the passthrough test: is a reasonable observer going to characterize
this as relaying the vendor's API, or as offering a real product whose
implementation happens to use the vendor's API? When the wrapping is
substantial and the model is genuinely interchangeable, it is a Customer
Application. When the wrapping is thin or the model identity is part of
the product surface, it is resale.

**Guardrails — a Lane 3 service must satisfy all of these:**

- **Named by function, not by model.** "Action-item extractor",
  "support-ticket triager", "SQL-result summarizer" — never "Claude
  endpoint" or "GPT-5 access".
- **Substantial non-call value-add.** A curated system prompt at minimum,
  and typically also retrieval, structured-output enforcement, eval-time
  guards, or deterministic post-processing. A naked call with no prompt
  engineering or post-processing fails this test.
- **Raw model output is not the product.** The consumer receives a
  structured, validated result, not a stream of tokens.
- **Model swappability.** The service must be designed so we can swap to
  a different model (including an open-weights one) without breaking the
  contract. If a service genuinely cannot function on any other model,
  it is borderline resale and needs a Lane 2 redesign.
- **No model selection exposed downstream.** The consumer never picks
  the model and never sees it in the response surface.

**Settlement:** the consumer pays for the service per task or per
subscription. We absorb token cost. Our margin is the difference between
service price and underlying token cost, and our defensibility is the
engineering work that built the service.

### Lane 4 — Registered specialists fulfilling work on their own hardware

**Used for:** requests dispatched to a specific human (or
human-operated) specialist who has signed up directly with us, has an
identity in `lib/complete`, and holds the means of production
themselves. Routed by expertise tag, queue subscription, or direct
assignment — not by model selection.

**How it runs:** a specialist creates an account, gets a stable
specialist ID, authenticates against `lib/complete`, and subscribes to a
queue scoped to whatever they have offered to serve. They pull pending
requests, fulfill them on their own machine, and post answers back
through the API. How they fulfill is their choice — answering by hand,
running a script they wrote, running an open-weights model on their own
GPU, orchestrating their own agent stack, calling whatever third-party
services they themselves are licensed for. We do not see and do not
prescribe the means.

`lib/complete` scores the submitted answer (consumer feedback, eval
harness, downstream usage signal) and credits the specialist's account.
Payout runs on whatever cadence the contractor agreement specifies.

**Why this is fine:** there is no model TOS in scope at *our* layer. The
specialist is a registered contractor; the work product is theirs to
produce and ours to receive under contract. The structure is the same
shape as Upwork, Mechanical Turk, Scale AI, Surge — a marketplace where
the platform brokers work between requesters and identified workers and
the workers own how they do the job.

**The compliance perimeter sits with the specialist.** If a specialist
chooses to power their answers using a paid OpenAI or Anthropic key,
that is a relationship between them and the vendor, governed by *their*
agreement with that vendor, and it must qualify as a Customer
Application on the specialist's side (the same logic as Lane 3, but
applied at the specialist's scope, not ours). The contractor agreement
states this explicitly and puts the obligation on the specialist. We
are not facilitating resale; we are receiving completed work from a
contractor who is responsible for their own tooling.

**Guardrails — a Lane 4 specialist must satisfy all of these:**

- **Verified identity.** Real-name signup, payment account, tax form
  (W-9 in US, W-8BEN otherwise) before any payout is enabled.
- **Signed contractor agreement.** Covers: IP assignment of output to
  the requester via us, confidentiality of prompt content, prohibition
  on retaining or reusing prompt content outside the task, obligation
  to comply with any third-party vendor terms they choose to involve,
  and an indemnity if they breach those vendor terms.
- **Quality and scoring loop.** Specialists are scored on accepted
  answers; persistent low scores reduce queue access and eventually
  remove the account. This is the mechanism that keeps the marketplace
  honest without us policing tools.
- **Confidentiality classification on the request.** Some requests
  (PII, regulated content) are not eligible for Lane 4 at all and
  `lib/complete` will not dispatch them to this lane. Specialists never
  see content they are not cleared for.
- **Anti-laundering check on the inbound side.** If a Lane 4 request is
  explicitly labeled "human-served" by the consumer, the answer must be
  produced by a human and the specialist agrees not to launder LLM
  output as their own. We do not currently have a perfect detector for
  this, so the contractual commitment carries the weight.
- **No prompt content leaves the specialist's machine outside the task.**
  Specialists may not log, store, or share prompt content for any
  purpose other than fulfilling the assigned task.

**Settlement:** per-accepted-answer or per-token payout to the
specialist, funded by what the consumer pays for the request. Margin
is the difference, plus any quality premium the consumer paid for.
Payouts handled through a payments processor (Stripe Connect, Wise, or
equivalent) so the specialist relationship is W-9/1099-shaped, not
employment-shaped.

**What the router does for Lane 4:**

- Matches inbound requests to eligible specialists by expertise tag,
  availability, current load, and historical quality score.
- Enforces a per-request timeout; redispatches to another specialist
  if the assigned one does not respond.
- Captures the answer, runs it through scoring, credits the specialist
  on accepted answers, applies a quality penalty on rejected ones.
- Refuses to dispatch confidentiality-classified requests to any
  specialist not cleared for them.
- Strips and never persists any third-party credentials the specialist
  uses on their side — the request/response surface is the only thing
  we see.

## The pool — `pools.eloquentanalytics.com`

The supply side of `lib/complete` is exposed as a single marketplace
called the pool, hosted at `pools.eloquentanalytics.com`. Every
participant who fulfills work — human, self-hosted-model operator,
hosted-provider relay, or hybrid — registers once, signs one
contract, and earns through one settlement system.

The framing is a mining pool, the same shape as a Bitcoin or Ethereum
mining pool: many independent participants contribute work, the pool
brokers it against demand, scores the answers, and credits each
participant per accepted token or accepted task. When accrued credit
crosses a minimum threshold the participant cashes out to a real-world
payment account.

### What "tokens" means in the pool

Tokens here are LLM tokens — the natural unit of inference work. Pool
balances are denominated in dollars; tokens are the measurement that
drives the credit calculation. There is no cryptocurrency, no
blockchain, no token issuance, and no speculative asset. Bittensor
inspired the marketplace shape; the settlement layer is fiat through a
payments processor. We are not running an ICO and we are not issuing a
coin.

### What modes a participant can run

A participant declares a mode at registration. Mode affects what work
they are eligible to receive; the contract they sign does not change.

- **Human-served.** Fulfills assigned tasks by hand. Eligible for tasks
  the consumer has explicitly labeled human-served, and for any other
  task they qualify for by expertise tag.
- **Self-hosted inference.** Runs an LLM on their own hardware
  (open-weights, fine-tuned, ensembles, agents — anything) and writes
  a fulfillment script that polls the queue.
- **Hosted-provider relay.** Fulfills using their own paid account with
  an open-weights inference provider — OpenRouter, Together, Fireworks,
  Groq, Cerebras, DeepInfra, or equivalent. The compliance perimeter for
  that vendor relationship sits with the participant.
- **Hybrid.** Any combination of the above (e.g., a script that
  first-passes with a hosted provider and escalates uncertain cases to
  a human reviewer).

**What participants may not do.** Use a personal or commercial closed-
frontier vendor key (OpenAI direct, Anthropic direct, Google direct) to
fulfill pool work. That is the OpenClaw pattern and a contractual
breach. Closed-frontier completions are served only through Lane 2
(consumer's own BYOK) or Lane 3 (an operator-run Customer Application).
The pool does not broker closed-frontier inference.

### One contract for all participants

Every pool participant signs the same contractor agreement at signup.
The mode flag does not change the agreement, only the work eligibility.
The agreement covers:

- IP assignment of accepted output to the requester via us.
- Confidentiality of prompt content. No logging, retention, or reuse
  outside the assigned task.
- Identity verification and tax forms (W-9 in US, W-8BEN otherwise)
  before any payout is enabled.
- Compliance with any third-party vendor terms the participant
  involves in their fulfillment. Indemnity for breach.
- Quality scoring. Persistent low scores reduce queue access and
  eventually remove the account.
- No closed-frontier vendor keys used in fulfillment of pool work, per
  the prohibition above.
- Anti-laundering on human-served tasks. Submitting LLM-generated
  output under a human-served label is a breach.

### Earnings and cash-out

Earnings accrue on accepted answers, scored in real time. The pool
dashboard shows current balance, recent task history, score
distribution, and pending payouts. Cash-out is available once accrued
credit crosses a configurable threshold (initial: $50). Payouts run
on-demand above threshold or on a weekly automatic schedule, by
participant preference. Payments flow through a payments processor
(Stripe Connect or equivalent) so the relationship is contractor-
shaped, not employment-shaped.

Rejected tasks do not credit. Disputed scores go through a review
queue with a fixed SLA. Persistent loss in dispute counts toward the
quality penalty.

### How the pool relates to the lanes

The pool is the operational supply side of Lanes 1, 3, and 4. Lane 2
does not touch the pool — BYOK requests flow directly to the vendor
under the consumer's own key, with no pool participant brokered.

- **Lane 1 work** (open-weights inference for consumers who pay per
  token): routed to pool participants in self-hosted or hosted-provider-
  relay modes. Per-token settlement on both sides.
- **Lane 3 work** (high-level abstracted services): the underlying
  completion behind a Lane 3 service may be sourced from the pool. The
  Lane 3 guardrails (named by function, structured output, model
  swappability, no model identity surfaced) still apply at the service
  contract with the consumer; the fulfillment beneath is pool-shaped.
- **Lane 4 work** (named-specialist dispatch): routed by expertise tag
  or direct assignment to specific pool participants. Quality-premium
  pricing flows through if the consumer paid for a higher tier.

A single participant can be eligible for work across multiple lanes
simultaneously. The lane is invisible to them too — they see queued
tasks, they fulfill them, they get paid. Internal accounting maps each
piece of work to the right lane for downstream settlement with the
consumer.

## How the router enforces this

Every specialist and service registered with `lib/complete` declares its
lane at registration. The router:

- Refuses to dispatch a Lane 1 request if no upstream provider is
  configured or the upstream is failing.
- Refuses a Lane 2 request that arrives without a caller key, and
  refuses to log or persist that key beyond the request lifetime.
- Refuses to register a Lane 3 service that does not pass the abstraction
  check: no system prompt, no defined task surface, no structured-output
  contract, no post-processing — registration rejected.
- Refuses to dispatch a Lane 4 request to any specialist who is not
  identity-verified, contract-signed, and cleared for the request's
  confidentiality classification.
- Refuses to dispatch any Lane 1, 3, or 4 work to a pool participant
  whose registration is incomplete, whose tax form is missing, whose
  contract is unsigned, or whose declared mode is incompatible with
  the work type. Pool eligibility is the gating check before the
  lane-specific check runs.

The registration-time check is the place this policy gets teeth. A
specialist author cannot accidentally ship a passthrough wrapper as
Lane 3, and a Lane 4 specialist cannot accidentally receive a request
they are not cleared for.

The router never surfaces lane identity to the caller. Response shape,
latency hints, and error codes are identical across lanes. Internally
each lane has its own settlement, observability, and compliance
plumbing, but those are operator concerns. From the API surface the
four lanes are a single endpoint.

## What we explicitly do not do

- We do not accept third-party personal OpenAI or Anthropic keys for the
  purpose of serving completions to other consumers. Pooling personal
  keys to fulfill third-party prompts is the pattern both vendors have
  enforced against (Anthropic's OpenClaw action being the obvious
  example). We treat that as a hard line.
- We do not run a "rent your spare API capacity" marketplace for closed
  models. The economics do not work, the TOS forbids it, and the
  enforcement risk is concentrated on us as the operator.
- We do not mark up closed-model tokens as a product. If the consumer
  wants closed-model completions priced per token, they bring the key
  (Lane 2). If they want a service that happens to use a closed model,
  they buy the service (Lane 3).
- We do not advertise Lane 3 services by model identity. "Backed by
  Claude" is not a marketing line; "extracts action items at 96%
  precision" is.

## When this document changes

This file is rewritten — not silently edited — whenever any of the
following happens:

- A vendor's commercial terms shift in a way that affects one of the
  three lanes.
- We sign a Service Provider, Distribution, or equivalent agreement with
  a closed-model vendor that opens up a new lane (e.g., licensed resale
  of a frontier model). That becomes Lane 4 and gets its own section.
- We add a new model class with materially different terms.
- We discover that a Lane 3 service has drifted into passthrough territory
  and the guardrails need tightening.

The lane definitions are load-bearing. They shape pricing, contracts,
infrastructure, and registration logic. Changes here cascade.
