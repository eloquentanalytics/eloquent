# EloquentProxy Queue Migration - Complete

## What Changed

### Architecture
- **Before**: Direct API calls to OpenRouter via dialai
- **After**: Queue-based calls to EloquentProxy with intelligent model selection

### New Features
1. **Intelligent Model Selection** - LLM analyzes poll questions to select optimal models
2. **Queue-based Execution** - Built-in retry logic, exponential backoff
3. **Architecture Diversity** - Automatically selects models from different architecture groups (ADG-01, ADG-04, ADG-08, etc.)

### Files Added
- `src/lib/eloquent-queue-client.ts` - Queue client wrapper
- `src/lib/model-registry.ts` - EloquentProxy /v1/models integration
- `src/lib/model-selector.ts` - LLM-driven model selection
- `src/lib/dial/queue-llm-wrapper.ts` - Drop-in replacement for dialai's callLlmWithTools

### Files Removed
- `src/lib/litellm-registry-cache.ts` (legacy)
- `src/lib/dial/registry.ts` (legacy)
- `src/surfaces/model_variant_seo_surface.ts` (depended on legacy)
- `src/surfaces/static_anonymous_html.ts` (depended on legacy)

### Environment Variables
**Removed:**
- `DIALAI_LLM_BASE_URL`
- `OPENROUTER_API_TOKEN`
- `LITELLM_BASE_URL`
- `LITELLM_MASTER_KEY`

**Added:**
- `PROXY_BASE_URL=https://polls.eloquentanalytics.com` <!-- TODO: replace with the actual proxy URL on DigitalOcean -->

- `PROXY_API_KEY=yyOOt7df7xWgxxW3FpX4fTqOKvlhdOmo7DkwcZEen6U=`

## Testing Completed

### Local Integration Tests ✅
- Model registry: 41 models fetched
- Preset selection: 10 models for "fast" preset
- Criteria selection: 5 efficient models under $1/M tokens
- Queue client: Simple completions working (5.5s latency)
- Function calling: Tool calls working correctly

### Next Steps for Deployment

1. **Update Droplet Environment Variables** (`/opt/eloquent/.env`)
   - Remove old DIALAI_* and LITELLM_* vars
   - Add PROXY_BASE_URL and PROXY_API_KEY
   - Then SSH to the Droplet: `cd /opt/eloquent && docker compose up -d polls`

2. **Deploy to Staging**
   ```bash
   git add .
   git commit -m "feat: migrate to EloquentProxy queue with intelligent model selection"
   git push origin main
   ```

3. **Verify Staging**
   - Test authenticated poll: POST /api/poll
   - Test free poll: POST /api/poll (unauthenticated)
   - Check queue polling behavior in logs
   - Verify model selection is working

4. **Monitor Key Metrics**
   - Poll completion rate (should be ≥99%)
   - P50 latency (expect ~5-10s per model due to queue)
   - Model diversity (check votes array for architecture variety)
   - Cost per poll (should be similar or lower)

## API Changes

### New Optional Parameter
```json
POST /api/poll
{
  "question": "What's the best database for a startup?",
  "options": ["PostgreSQL", "MongoDB", "MySQL"],
  "preset": "broad",
  "model_selection_hint": "I need cheap models with long context"  // NEW
}
```

### Model Selection Examples

**Preset-based (fast/broad/strong):**
- `fast` → efficient tag, $1/M max, prefer fast
- `broad` → generalist tag, architecture diversity, $5/M max
- `strong` → frontier_quality tag, prefer large context

**LLM-driven (no preset specified):**
- Selector LLM analyzes question + options
- Returns criteria (tags, cost limits, diversity preferences)
- System filters registry and returns optimal models

## Rollback Plan

If issues arise:
1. Revert commit
2. Restore old environment variables
3. Redeploy previous version
4. OpenRouter credentials remain valid

## Performance Expectations

- **Queue overhead**: +5-10s per poll (acceptable for retry benefits)
- **Model diversity**: Expect ADG-01, ADG-04, ADG-08 models in "broad" polls
- **Cost**: Similar or lower (EloquentProxy has competitive pricing)
- **Reliability**: Higher (queue retries up to 10 times)

## Success Criteria

✅ Type checking passes
✅ Build succeeds
✅ Integration tests pass
✅ Model registry accessible
✅ Queue client working
✅ Function calling working

Ready for staging deployment!
