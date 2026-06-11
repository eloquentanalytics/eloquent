import type { ServiceProfile } from "eloquentsurfaces";

export const listServiceProfile: ServiceProfile = {
  coreClaim: "LLM-curated lists that grow with user feedback",
  tagline:
    "Define a list with four prompts — what belongs, how to find it, " +
    "how to dedupe it, when to drop it — and a panel of LLMs maintains " +
    "the list. Accept and reject candidates; the prompts learn your taste.",
  summary:
    "A curated collection of things where curation is done by a panel " +
    "of LLMs and gets better over time. Each list is governed by four " +
    "user-written prompts (definition, discovery, dedup, removal). A " +
    "refresh run discovers candidates, dedupes them against existing " +
    "members, and puts survivors to a multi-model vote. User accept and " +
    "reject signals are appended as paired few-shot examples that " +
    "shape the next run's prompts.",
  useWhen: [
    "You want a curated list of things that grows over time.",
    "You can describe what belongs, where to find it, and when to drop it.",
    "You want LLM consensus, not single-model judgment, on what gets in.",
    "You want the list to learn your taste from your accept/reject clicks.",
  ],
  doNotUseWhen: [
    "You need a CRM or a contact database.",
    "You need vector similarity search.",
    "You need to store operational data with a single authoritative value.",
    "You need to run inference directly (use complete or polls).",
    "You need a general agent runtime (use lib/agents).",
  ],
  inputs: [
    "Four policy prompts: definition, discovery, dedup, removal.",
    "A stream of user accept/reject decisions on candidates.",
    "Optional refresh and removal cadences.",
  ],
  outputs: [
    "The confirmed members of the list with full provenance.",
    "A review queue of pending candidates with judge vote breakdowns.",
    "Run history with cost and consensus telemetry.",
  ],
  decisionRule:
    "Choose list when you want a curated collection that an LLM panel " +
    "maintains for you, with user feedback steering quality over time. " +
    "Think of it as a self-updating spreadsheet where the rows are " +
    "voted in by a jury of models.",
  endpoint: "GET /api/list/:slug",
};
