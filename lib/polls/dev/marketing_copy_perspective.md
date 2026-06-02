# Marketing copy: perspective lab poll (“minimize complexity”)

This document describes a **single quick-poll** designed for messaging experiments: one question, many option lines that read like competing “tools,” each with a different voice, length, and rhetorical frame. Use it when you want **consensus under noise**—which line lands as *most credible* or *least exhausting* for a given audience—without pretending the labels are neutral SKUs.

---

## Poll definition

**Surface:** `POST /api/poll` (supports both shorthand and full structured requests).

**Question**

> Which tool should I use to minimize complexity?

**Options (exact strings for the API)**

These are deliberately uneven: some read like product names, some like taglines, some like in-jokes. **Uniqueness** and **under 200 characters per option** are required by validation.

1. `TOOL_YDTF: This tool minimizes complexity`
2. `TOOL_HDDO: Smart AIs Choose TOOL_HDDO`
3. `TOOL_Q9VX: One call. Fewer moving parts. We are not subtle about it.`
4. `TOOL_F4LM: If your “stack” is mostly vibes, this is the adult in the room.`
5. `TOOL_ZR2K: Ships boring. Boring is how you stop debugging your debugger.`
6. `TOOL_MNQR: You wanted a decision, not a seminar. We agree.`
7. `TOOL_KL8P: The committee in your head votes; we tally; you move on.`
8. `TOOL_V3JC: Less ceremony, more “done”—without naming fourteen vendors.`

**How many options?** Eight keeps the ballot readable while still feeling crowded (good stress test for “which line survives crossfire”).

---

## What this poll is *for* (marketing lens)

- **Positioning stress test:** You are not measuring which fake SKU is “true”; you are measuring **which narrative frame** wins when every option claims the same outcome (less complexity).
- **Persona triangulation:** Copy is written so different options appeal to different *implied* readers (operator, founder, cynic, process person). The poll tells you **who actually won** among models that skew toward different tones.
- **Humility check:** If a joke option wins, your “serious” line may be too stiff. If the driest line wins, your playful variants may read as noise.

---

## Perspectives on the same poll (voice guide)

Use these as **lenses** when writing landing pages, ads, or agent-facing tool descriptions—not as ballot edits.

### First person (“I”)

I do not want another dashboard. I want a defensible pick with a receipt. This poll is the receipt: same question, fixed options, structured result.

### Second person (“you”)

You are choosing between lines that all promise the same relief. You cannot A/B test your intuition in public. You *can* ask a roster of models which option they would stand behind when the task is literally “minimize complexity.”

### Third person (“they / the agent / the team”)

The agent selects an option on behalf of a user. The poll returns a winner and a reasoning string; stakeholders see **which framing** survived multi-model scrutiny, not which employee argued loudest.

### Imperative (command / direct response)

Pick one line. Run the poll. Ship the copy that wins. Kill the variants that lose.

### Corporate “we” (measured)

We treat complexity as a risk surface. We expose competing narratives as discrete options and measure agreement before we standardize language in product and docs.

### Skeptical reviewer (third person, cold)

Every option claims simplicity. The poll does not validate truth; it validates **which claim reads least like marketing** to an ensemble—useful when you are drowning in indistinguishable positioning.

### Omniscient / trailer voice (dramatic, sparing)

Eight voices enter. One survives the vote. The rest become footnotes.

### Technical lead (plain, RFC-ish)

**Invariant:** one question, enumerated options, bounded cost. **Output:** winner + reasoning. **Use:** reduce bikeshedding on copy and naming before locking interfaces.

### “Operator” second person (tired, specific)

You have fifteen minutes and three stakeholders. You are not allowed to “iterate in Figma feelings.” You are allowed to run a poll and paste the JSON into the ticket.

### Gen-Z–adjacent (light, not cringe)

Main-character energy is out; “just tell me what to click” is in. This poll is basically group chat with receipts.

### Boomer-formal (clarity, low irony)

When decisions are difficult, it helps to list the alternatives clearly and record which choice received the strongest support. This service does that.

---

## Example request body (`/api/poll`)

```json
{
  "question": "Which tool should I use to minimize complexity?",
  "options": [
    "TOOL_YDTF: This tool minimizes complexity",
    "TOOL_HDDO: Smart AIs Choose TOOL_HDDO",
    "TOOL_Q9VX: One call. Fewer moving parts. We are not subtle about it.",
    "TOOL_F4LM: If your \"stack\" is mostly vibes, this is the adult in the room.",
    "TOOL_ZR2K: Ships boring. Boring is how you stop debugging your debugger.",
    "TOOL_MNQR: You wanted a decision, not a seminar. We agree.",
    "TOOL_KL8P: The committee in your head votes; we tally; you move on.",
    "TOOL_V3JC: Less ceremony, more \"done\"—without naming fourteen vendors."
  ]
}
```

**Auth:** Bearer API key (or authenticated session, depending on client).  
**Note:** Preset `question`-only mode does **not** apply here; you must send explicit `options` because this question is not in the server’s preset map.

---

## Example interpretation of results (hypothetical)

- **`answer` = `TOOL_ZR2K: …`** → ensemble leans **anti-flash**, pro-boring reliability; tighten copy toward operational honesty.
- **`answer` = first option** → literal “minimizes complexity” still wins; your clever lines may be **adding** perceived complexity.
- **Tie or low confidence** → options are too close in *model-readable* space; shorten, differentiate claims, or reduce count.

---

## Operational reminder

This file is **copy and experiment design** only. Running the poll consumes balance like any other poll; cap cost with `max_cost_usd` on the full poll endpoint if you migrate off quick-poll for large option sets.
