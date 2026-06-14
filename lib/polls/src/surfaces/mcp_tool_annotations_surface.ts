import type { SurfaceRegistration } from "eloquentsurfaces";

// This surface documents the MCP tool annotations applied directly in src/routes/mcp.ts.
// The actual annotation values are set via the MCP SDK's registerTool options.
//
// Annotations applied:
//   poll_question:  readOnlyHint=false, destructiveHint=false, idempotentHint=false, openWorldHint=true
//   get_poll_result: readOnlyHint=true, destructiveHint=false, idempotentHint=true, openWorldHint=true
//   get_balance:    readOnlyHint=true, destructiveHint=false, idempotentHint=true, openWorldHint=true

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "mcp_tool_annotations_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "MCP tool annotations with behavioral hints and output schemas for client validation",
    user_story:
      "As an MCP client, I read tool annotations to understand side effects before invoking, so I can warn users before destructive operations and cache results for idempotent reads, because annotations are the spec-standard way to communicate tool behavior.",
    artifacts: ["MCP tool annotations: readOnlyHint, destructiveHint, idempotentHint, openWorldHint"],
    detection_rule: "MCP tools/list returns tools with annotations object",
    standard_refs: ["MCP 2025-06-18 Specification"],
  },
};
