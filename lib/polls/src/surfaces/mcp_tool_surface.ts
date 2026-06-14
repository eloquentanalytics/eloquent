import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "mcp_tool_surface",
    category: "standard",
    user_types: ["coding_agent"],
    description: "Model Context Protocol server exposing poll_question, get_poll_result, and get_balance tools",
    user_story:
      "As an agent hosted in an MCP client, I invoke poll_question and related tools so my host can discover schemas and auth like any other tool, instead of hand-building REST calls and parsing ad hoc responses.",
    artifacts: ["POST /api/mcp", "MCP tool: poll_question", "MCP tool: get_poll_result", "MCP tool: get_balance"],
    detection_rule: "MCP JSON-RPC request to /api/mcp with tool invocation",
    standard_refs: ["Model Context Protocol"],
  },
};
