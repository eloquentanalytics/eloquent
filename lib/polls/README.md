# Eloquent Poll

Multi-model consensus polling API. Sends your question to multiple frontier LLMs simultaneously, tallies their votes, and returns the consensus winner with confidence metrics, per-model breakdowns, and cost tracking.

**Production:** https://polls.eloquentanalytics.com

## How it works

1. Submit a question with 2+ options
2. The API fans out to a roster of LLMs (configurable via presets: `broad`, `fast`, `strong`)
3. Each model votes independently using tool-based structured output
4. FPTP tally determines the winner, with early termination when mathematical lock or confidence threshold is reached
5. You get back the winner, full tally, per-model votes, timing, and cost

## SDK & CLI

The [`eloquentpolls`](https://www.npmjs.com/package/eloquentpolls) npm package provides a TypeScript SDK and CLI for the API.

```bash
npm install eloquentpolls
```

**SDK:**

```typescript
import { EloquentPoll } from "eloquentpolls";

const client = new EloquentPoll({ apiKey: "ep_k_xxx" });
const result = await client.poll({
  question: "Which database for a new SaaS?",
  options: ["PostgreSQL", "MySQL", "SQLite"],
});
console.log(result.winning_option); // "PostgreSQL"
```

**CLI:**

```bash
npx eloquentpolls "Best JS runtime?" --options "Node,Deno,Bun" --key ep_k_xxx
```

Source and docs: [github.com/eloquentanalytics/eloquentpolls](https://github.com/eloquentanalytics/eloquentpolls)

## API

Interactive docs: https://polls.eloquentanalytics.com/api/docs

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/poll` | POST | Run a consensus poll |
| `/api/poll/dry-run` | POST | Estimate cost without running |
| `/api/results/:id` | GET | Retrieve a poll result |
| `/api/health` | GET | Service health check |

Balance, deposits, and payment operations are served by the **account service** (`GET https://account.eloquentanalytics.com/api/balance`), not by this service.

## Stack

- **Runtime:** Node.js + Hono
- **Database:** Neon (PostgreSQL) + Drizzle ORM
- **Auth:** Auth0
- **Payments:** Stripe (metered billing) + x402 (USDC)
- **LLM routing:** Jobs board (complete-queue) + LiteLLM proxy (multi-model fan-out; polls submits jobs via `JOBS_BASE_URL`, does not call LLM providers directly)
- **Hosting:** DigitalOcean (Droplet + Docker Compose)

## Project structure

```
src/
  routes/          API route handlers
  lib/             Core logic (polling engine, billing, auth)
  surfaces/        Surface-specific configurations
  static/          Landing page and static assets
packages/
  eloquentpolls/   SDK + CLI (published to npm)
drizzle/           SQL migrations
scripts/           Deploy and migration scripts
dev/               Specs, criteria docs, screenshots
```

## Development

```bash
npm install
cp .env.example .env.local   # fill in secrets
npx tsx src/index.ts          # start dev server
```

## License

MIT
