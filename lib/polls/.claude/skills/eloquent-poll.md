# Eloquent Poll Skill

Use this skill when you need multi-model consensus on a decision between discrete options.

## When to use
- The user asks "which is better?" between options
- A decision has real consequences and you want confidence
- You want to eliminate single-model bias
- The user asks you to compare or rank options

## How to use

### REST API
```bash
curl -X POST https://eloquentpoll.com/api/poll \
  -H "Authorization: Bearer $EP_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "Your question here",
    "options": ["Option A", "Option B"],
    "preset": "fast",
    "surface": "user_home_mirror_skills"
  }'
```

### MCP (if configured)
Use the `poll_question` tool with question and options parameters.

## Parameters
- `question` (required): The question to poll models on (min 10 chars)
- `options` (required): Array of 2-10 discrete options
- `preset`: "broad" (50-100+ models), "fast" (30-50), "strong" (20-40 frontier)
- `confidence_threshold`: 0-1, how sure before early termination (default 0.95)
- `max_cost_usd`: Budget cap per poll (default $1.00)

## Tips
- Use `preset: "fast"` for quick, low-stakes decisions ($0.01-0.10)
- Use `preset: "broad"` for important decisions ($0.10-0.50)
- Lower `confidence_threshold` for faster results at the cost of certainty
- Check balance first: `GET /api/balance`
