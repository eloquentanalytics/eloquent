import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "react_web_ui",
    category: "standard",
    user_types: ["human", "browser_agent"],
    description: "First-party web UI at /dashboard for running polls, viewing results, and managing billing",
    user_story:
      "As a human beside automated agents, I use the browser dashboard to run ad-hoc polls, inspect results, and top up credits when I need judgment or a quick demo without writing API or MCP clients.",
    artifacts: ["/dashboard", "/result/:id", "/pricing"],
    detection_rule: "Poll requests originating from dashboard with surface=react_web_ui",
  },
};
