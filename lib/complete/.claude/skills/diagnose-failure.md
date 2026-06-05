# /diagnose-failure

Guide the full failure-to-test workflow: trace a production or local failure, generate a fixture and test case, implement a fix, deploy, and verify.

## Workflow

### 1. Identify the failure

Check the admin traces endpoint for recent failures:

```bash
curl -s -H "Authorization: Bearer $ELOQUENT_API_KEY" \
  https://complete.eloquentanalytics.com/v1/admin/traces | jq '.traces[0]'
```

Or for local dev:

```bash
curl -s -H "Authorization: Bearer $ELOQUENT_API_KEY" \
  http://localhost:3000/v1/admin/traces | jq '.traces[0]'
```

Or look for local trace files in `./traces/`.

### 2. Extract fixture + test skeleton

```bash
# From a local trace file:
npx tsx scripts/trace-to-fixture.ts ./traces/<filename>.json

# From the admin endpoint:
curl -s -H "Authorization: Bearer $ELOQUENT_API_KEY" \
  https://complete.eloquentanalytics.com/v1/admin/traces/<correlationId> \
  | npx tsx scripts/trace-to-fixture.ts -

# From admin endpoint directly:
npx tsx scripts/trace-to-fixture.ts --url https://complete.eloquentanalytics.com/v1/admin/traces/<correlationId>
```

This creates:
- A fixture in `tests/fixtures/responses/native/<slug>.ts`
- A test skeleton printed to stdout (paste into `tests/unit/production-edge-cases.test.ts`)

### 3. Reproduce (red)

1. Paste the test skeleton into `tests/unit/production-edge-cases.test.ts`
2. Adapt it to use the fixture and set up appropriate mocks
3. Run: `npm test -- --grep "<error message>"`
4. Confirm the test fails (red) for the right reason

### 4. Fix (green)

1. Implement the fix in the appropriate module
2. Run: `npm test`
3. Confirm the new test passes and no regressions

### 5. Deploy

1. Commit and push to `main`
2. Poll production until the new code is live:

```bash
curl -s -H "Authorization: Bearer $ELOQUENT_API_KEY" \
  https://complete.eloquentanalytics.com/v1/models | head -c 200
```

### 6. Monitor

Check Axiom or the admin traces endpoint for recurrence of the same error pattern after deployment.

## Key files

- `src/handler.ts` — pipeline orchestrator (most fixes go here)
- `src/observability/trace.ts` — InteractionTrace type
- `src/observability/buffer.ts` — in-memory ring buffer
- `src/observability/routes.ts` — admin traces endpoints
- `tests/unit/production-edge-cases.test.ts` — production-derived tests
- `tests/fixtures/responses/native/` — fixture directory
- `scripts/trace-to-fixture.ts` — trace-to-fixture converter
