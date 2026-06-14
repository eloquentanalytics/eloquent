import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "cli_wrapper",
    category: "standard",
    user_types: ["human", "coding_agent"],
    description: "CLI binary for running polls from the terminal via npx eloquentpolls",
    user_story:
      "As an operator or script-wrapped agent, I use the CLI so I can fire polls from shells, CI, or jump boxes without importing a full SDK, because one-shot terminal access is often all I have.",
    artifacts: ["packages/eloquentpolls/src/cli.ts", "npx eloquentpolls"],
    detection_rule: "Poll requests with surface=cli_wrapper from CLI tool",
  },
};
