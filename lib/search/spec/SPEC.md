# Search Library Specification

Language-neutral specification for the `search` library in the Eloquent
monorepo. Like every other unit under `lib/`, search is both an importable
library and a standalone deployable service. It is read alongside the root
`SPEC.md` (the tool-and-surface model and the local-versus-remote backend
model) and `dev/MONOREPO_SPEC.md`.

## 1. Purpose

Search is a general-purpose search agent. You send it an OpenAI-compatible chat
request, it runs a web search, summarizes what it found into a direct answer
with citations, and returns an OpenAI-compatible completion. It is a small,
fast, single-turn agent, not a chat model and not a crawler.

It exists for two callers at once. A human or an agent can hit it directly as a
quick "search and tell me" endpoint. And the jobs service uses it as a backend
tool to inject search results into a prompt at the moment a worker claims a job,
for any request that asked for web search but landed on a model that cannot
search natively.

Search is distinct from its neighbors. Lookup is a key-value store whose value
is resolved by an LLM and memoized by key. Jobs is the inference job board that
brokers chat completions to workers. Search sits between a query and the open
web, returning a synthesized answer. It owns no model inventory and runs no
worker pool.

## 2. Position in the monorepo

Search follows the service-equals-lib model from the root spec. It is a
`Backend`, a single tool handler plus its descriptor, together with the surface
registrations that expose an OpenAI-compatible facade. It owns no port and no
process of its own.

The canonical tool name is `web_search`. A deployment that runs search locally
imports the handler in-process. A deployment that does not wires `web_search` to
`httpProxyHandler` pointed at a box that does. The caller, jobs included, never
knows which, so search can be co-located with jobs in one image or split onto
its own box with no code change. This is the same indirection every other tool
gets.

## 3. Database ownership

Search owns the `search` schema, added to `db/bootstrap.sql` with its own role
beside the others. It has full write on `search` and the platform's open read
on every other schema. It never writes another schema.

One table backs the result cache.

```sql
CREATE TABLE search.cache (
  query_hash  text PRIMARY KEY,        -- sha256 of the canonicalized query
  query_text  text NOT NULL,           -- the normalized query, kept for inspection
  provider    text NOT NULL,           -- which backend produced results, e.g. 'brave'
  results     jsonb NOT NULL,          -- raw provider hits: [{title,url,snippet,rank}]
  summary     text NOT NULL,           -- the synthesized answer
  citations   jsonb NOT NULL,          -- [{n,url,title}] referenced by the summary
  summarizer  text NOT NULL,           -- model alias used to summarize
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL     -- created_at + the configured TTL
);

CREATE INDEX ON search.cache (expires_at);  -- freshness sweep
```

## 4. The search and summarize loop

A request flows through four steps, all wrapped by the cache in section 6.

The query is derived first. If the request carries an explicit query field, that
is used verbatim. Otherwise the last user message in the chat request is the
query. The derived query is normalized (trimmed, whitespace-collapsed) before it
is hashed and before it is sent to the provider.

The provider runs next. Search calls the configured backend, BraveBackend by
default, and takes the top N results, each a title, a URL, and a snippet. N is
configurable.

Summarization follows. Search runs a fixed summarizer model at temperature zero
over a fixed prompt that takes the query and the ranked snippets and produces a
concise answer with inline numbered citations. The summarizer is itself a plain
chat completion with no web-search trigger set, so it never recurses back into
search. The summarizer call goes through the jobs board like any other
completion, or to a directly configured model, per section 10.

The response is assembled last, as an OpenAI-compatible completion. The
assistant message content is the summary with inline citation markers. The
response also carries an Eloquent extension field, `eq_citations`, an array of
the cited sources so a programmatic caller can read them without parsing prose.

## 5. BraveBackend

The provider is pluggable behind a small interface, a function from a normalized
query to a ranked list of results. BraveBackend is the first and default
implementation, calling the Brave Search API with `BRAVE_API_KEY`. It is the
restored form of the synthetic-search backend that lived in the old proxy at
`src/search` and was dropped in commit 24c7bc4, reshaped here as a standalone
provider rather than a transform inside a proxy.

Other providers can be added behind the same interface later. The provider name
is recorded on every cache row so results are always attributable to where they
came from.

## 6. Search result cache

The cache is the heart of the contract, because it is what makes repeated and
fanned-out queries return identical answers.

Every query resolves to a `query_hash`, the SHA-256 of the canonically
normalized query. Canonicalization uses the same recursive, key-sorted,
nothing-dropped discipline that the jobs service uses for request hashing, so
two spellings of the same query collapse to one key and no input is silently
lost. The key is derived from the query alone. It never includes the caller or
the model, so the cache is shared across every caller and every model.

A lookup that hits within the TTL returns the stored summary, citations, and raw
results unchanged. A miss runs the provider and the summarizer, stores the row
with `expires_at` set to now plus the configured TTL, and returns it. The TTL is
the single knob that trades freshness against determinism. A short TTL refreshes
the open web sooner. A longer TTL widens the window in which every caller sees
the same answer.

This is what satisfies the cross-model guarantee in section 8. Because the key
is the query and the answer is cached, every model that lacks native search and
is asked the same question receives the same injected summary, and the web is
searched once per question rather than once per model, even though injection
happens separately for each worker.

The determinism this depends on is the same property the jobs `hashRequest`
invariants protect. A non-deterministic or lossy key would split the cache and
break the guarantee, so search is a second consumer of those invariants, not
just idempotency.

## 7. HTTP surface

The primary endpoint is OpenAI-compatible.

`POST /v1/chat/completions` accepts a standard chat-completion body. The query is
derived per section 4, the agent runs, and the response is a standard completion
whose message is the summary plus the `eq_citations` extension. Streaming is out
of scope for v1; the call returns once the summary is ready.

A lower-level endpoint serves callers that want sources without a synthesized
answer. `POST /v1/search` takes a query and returns the ranked raw results and
the citations from cache, skipping the assistant summary. Both endpoints share
the same cache row, so a raw call warms the summary path and the reverse.

The backend tool descriptor `web_search` is the canonical name both endpoints
resolve to, and it is what other services bind against.

## 8. Integration with jobs

Injection happens at claim time, when a worker asks for work, not at submission.

When a worker calls the job board's claim endpoint, the board inspects the job it
is about to hand over. If that job carried an explicit web-search trigger and the
claiming worker's model lacks native web search, the board calls `web_search`,
resolved locally in-process or remotely through the proxy, with the job's derived
query. It receives the cached summary and appends it to the request as a context
message before returning the job to the worker. The worker then runs an ordinary
augmented completion and never sees the web-search trigger.

A worker whose model searches natively gets the job untouched and does its own
search. Because the search cache is keyed by query alone, every non-native worker
across a fan-out receives the identical summary even though each one triggered the
injection independently at its own claim. The search runs once, on the first
claim that misses the cache, and every later claim within the TTL is a hit.

One asymmetry is intentional and worth stating. Native-search models answer on
evidence they gathered themselves, while non-native models all answer on the same
injected summary, so a many-model comparison is not strictly evidence-matched.
That is the specified behavior; forcing native models onto the injected summary
would be a separate decision.

## 9. Authentication

The HTTP surface authenticates exactly like the other OpenAI-compatible services,
bearer keys delegated to `eloquentsurfaces/auth`, with the master key bypass for
internal callers. When search is imported and run in-process as a local backend,
the call is a direct function invocation with no auth hop, the same as any other
local tool in the merged backend.

## 10. Configuration

Boot configuration is environment only.

```
BRAVE_API_KEY=...                  # the default provider's credential
SEARCH_PROVIDER=brave              # which backend to use
SEARCH_RESULT_COUNT=5              # top-N hits to summarize
SEARCH_SUMMARIZER_MODEL=...        # model alias used to summarize, run at temp 0
SEARCH_SUMMARIZER_URL=...          # jobs board (or direct provider) the summarizer calls
SEARCH_SUMMARIZER_TOKEN=...        # bearer for the summarizer call
SEARCH_CACHE_TTL_SECONDS=900       # freshness-versus-determinism knob
DATABASE_URL=...                   # the search role
PORT=3000
BASE_URL=...                       # canonical public origin for surfaces
```

## 11. ServiceProfile and surfaces

Search supplies a `ServiceProfile` decision object, core claim "a quick
general-purpose search agent," with the use-when and do-not-use-when that steer
an agent toward it over a raw model call. It registers through `lib/surfaces`
like every service, so it gets `llms.txt`, the MCP and A2A cards, the OpenAPI
document, the agent homepage, and the discovery endpoints for free, with
`web_search` listed in the tool catalog.

## 12. Determinism and the shared-results guarantee

Stated once, plainly. The cache key is a deterministic canonical hash of the
query. The summarizer runs at temperature zero against a fixed model and a fixed
prompt. Within the TTL, identical queries return byte-identical summaries to
every caller and every model. This is the property the jobs claim-time injection
relies on, and it is why the `hashRequest` property invariants matter beyond
idempotency.

## 13. Non-goals for v1

Streaming responses, multiple simultaneous providers in one request, per-locale
or per-region result tuning, and a freshness override that bypasses the cache are
all out of scope for the first version. The TTL is the only freshness control.

## 14. References

The tool-and-surface model and the local-versus-remote backend model are in the
root `SPEC.md` and `dev/MONOREPO_SPEC.md`. The claim-time injection contract on
the jobs side is in `lib/jobs/spec/SPEC.md`. The hashing discipline this reuses
is the `hashRequest` and canonicalize logic in `lib/jobs/src/jobs.ts`. The
BraveBackend is the reshaped descendant of the dropped `src/search` from the old
proxy.
