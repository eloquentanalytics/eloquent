import type { ToolHandler } from "../types.js";

/**
 * "echo" — returns exactly what the caller sent: the normalized tool_call plus
 * the inbound request shape. No business logic; a deployable request inspector
 * that shows precisely how a surface normalized a request into a tool_call.
 */
export const mirrorHandler: ToolHandler = async (call, ctx) => {
  return {
    echo: {
      tool: call.tool,
      args: call.args,
      surface_id: call.surface_id,
      request_id: call.request_id,
      principal: call.principal,
    },
    request: {
      method: ctx.method,
      path: ctx.path,
      user_agent: ctx.header("user-agent") ?? null,
      content_type: ctx.header("content-type") ?? null,
    },
  };
};
