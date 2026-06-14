import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "llms_txt_and_markdown_docs_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "LLM-optimized documentation at /llms.txt and /llms-full.txt for agent discovery",
    user_story:
      "As an LLM agent doing web-style discovery, I fetch llms.txt (and full when needed) so I ingest a curated doc slice tuned for models, because it is faster and cleaner than scraping marketing pages.",
    artifacts: ["GET /llms.txt", "GET /llms-full.txt"],
    detection_rule: "GET request to /llms.txt or /llms-full.txt",
    standard_refs: ["llms.txt"],
  },
};
