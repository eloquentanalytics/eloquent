import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "canonical_api_surface",
    category: "standard",
    user_types: ["coding_agent", "human"],
    description: "Standard REST API endpoint for creating and running polls via POST /api/poll",
    user_story:
      "As an autonomous agent, I call POST /api/poll with structured JSON so I can run consensus polls from any stack, because plain HTTP is the most portable integration path when I am not using MCP or browser automation.",
    artifacts: ["POST /api/poll", "GET /api/results/:id", "GET /api/openapi.json"],
    detection_rule: "POST request to /api/poll with JSON body containing question and options",
    standard_refs: ["OpenAPI 3.1"],
  },
};
