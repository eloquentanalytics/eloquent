# Registry Presets Design

Design document for the model registry team. Describes new `preset.*` tags to add to models so that Eloquent Poll can implement curated preset populations.

## Problem

Eloquent Poll's current preset system is consumer-side: the poll service filters the model registry by ad-hoc tag queries at runtime to build a model roster for each poll. Which models belong to "Fast & Cheap" vs "Gold Standard" is determined by tag intersection logic in the consumer. The registry should be the authority on preset membership, since it has the fullest picture of model capabilities, quality, cost, and architecture.

## What the registry needs to do

Add three new `preset.*` tags to models. No new endpoints, no schema changes -- just new computed tags in the existing `tags` field, stamped during the model onboarding/refresh pipeline alongside existing tags.

### Preset membership tags

A model tagged `preset.fast_and_cheap` means "this model is in the Fast & Cheap population." A model can belong to multiple presets.

| Preset tag | Selection criteria | Intent |
|---|---|---|
| `preset.fast_and_cheap` | `pricing.budget` AND (`speed.ultra` OR `speed.fast`) | Budget models with low latency. Decent quality not required to be frontier. |
| `preset.gold_standard` | `quality.frontier` | Highest quality models regardless of cost or latency. |
| `preset.canvas` | `usecase.generalist` | Broadest generalist coverage. One per architecture group is enforced by the consumer's sampler, not by the tag. Tag every eligible generalist. |

These criteria use the existing tag taxonomy. If a model has `pricing.budget` and `speed.ultra`, it gets `preset.fast_and_cheap` appended to its `tags` string. The logic lives in the registry pipeline so it stays in sync as models are added or re-tagged.

### Criteria details

**`preset.fast_and_cheap`**
- Requires `pricing.budget` (blended price < $1/M tokens)
- Requires at least one of `speed.ultra` or `speed.fast`
- A model that is cheap but slow does NOT qualify
- A model that is fast but expensive does NOT qualify

**`preset.gold_standard`**
- Requires `quality.frontier`
- No cost, latency, or other filters -- the point is the best models regardless of expense
- The consumer uses the existing `capability.reasoning` and `capability.search` tags to generate config variants from this population (that's consumer-side logic, not the registry's concern)

**`preset.canvas`**
- Requires `usecase.generalist`
- The broadest preset -- every generalist model qualifies
- The consumer's sampler enforces "one per architecture group" at poll time; the registry should tag all qualifying models

## Tag examples

After implementation, a frontier model's tags field might look like:

```
usecase.generalist quality.frontier modality.multimodal context.long pricing.premium speed.fast arch.dense_transformer preset.gold_standard capability.reasoning capability.search
```

A budget model:

```
usecase.generalist quality.efficient pricing.budget speed.ultra arch.moe preset.fast_and_cheap preset.canvas
```

A frontier model that is also cheap and fast (would appear in multiple presets):

```
usecase.generalist quality.frontier pricing.budget speed.fast arch.dense_transformer preset.fast_and_cheap preset.gold_standard preset.canvas capability.reasoning
```

## How the consumer uses these tags

The consumer (Eloquent Poll) queries `preset.gold_standard` the same way it currently queries any other tag -- filter models where `tags` contains the value. From that population, the consumer:

1. Checks each model's `capability.reasoning` and `capability.search` tags to generate config variants (e.g., same model called with and without `reasoning_effort: "high"`)
2. Feeds the expanded population to a sampler that orders by architecture diversity (`architecture_group_id`)
3. Fires voters concurrently and checks consensus as results arrive

The registry does NOT need to know about config variants, architecture sampling, or execution. It only needs to stamp the three `preset.*` tags.

## Existing tags and fields the preset logic depends on

No changes needed to any of these -- just documenting the dependency:

- **`pricing.budget`**, **`speed.ultra`**, **`speed.fast`**: Used in `preset.fast_and_cheap` criteria
- **`quality.frontier`**: Used in `preset.gold_standard` criteria
- **`usecase.generalist`**: Used in `preset.canvas` criteria
- **`capability.reasoning`**, **`capability.search`**: Used by the consumer to expand models into config variants (already implemented)
- **`architecture_group_id`**: Used by the consumer's sampler for stratified ordering (already implemented)

## Implementation note

`preset.*` tags depend on other computed tags (`pricing.*`, `speed.*`, `quality.*`, `usecase.*`). They must run as a later step in the same pipeline pass, after the dependency tags have been stamped.
