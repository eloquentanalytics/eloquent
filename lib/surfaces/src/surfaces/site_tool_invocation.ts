import type { Principal, SurfaceRegistration, ToolCall } from "../types.js";

const SURFACE_ID = "site_tool_invocation";

/**
 * Active surface: POST /api/tools/list_surfaces and POST /api/tools/get_surface.
 * Each route parses JSON body args, builds a ToolCall, and dispatches to the backend.
 *
 * NOT included in builtinSurfaces (see surfaces/index.ts) — this is the
 * deployable's own catalog surface, registered by createSurfacesApp.
 */
export const siteToolInvocationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: SURFACE_ID,
    category: "standard",
    user_types: ["coding_agent"],
    description: "HTTP endpoints for querying the surface catalog programmatically",
    user_story:
      "As an agent, I POST to /api/tools/list_surfaces or /api/tools/get_surface to query the catalog, because these traced tool endpoints let me discover and inspect every surface the deployment exposes.",
    artifacts: ["POST /api/tools/list_surfaces", "POST /api/tools/get_surface"],
    detection_rule: "POST request to /api/tools/list_surfaces or /api/tools/get_surface",
  },
  tools: ["list_surfaces", "get_surface"],
  openapi: {
    "/api/tools/list_surfaces": {
      post: {
        summary: "List all registered surfaces",
        description: "Returns the full surface catalog. Optionally filter by category.",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  category: {
                    type: "string",
                    enum: ["standard", "emerging", "speculative"],
                  },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Array of SurfaceMetadata objects" } },
      },
    },
    "/api/tools/get_surface": {
      post: {
        summary: "Get a single surface by pattern_id",
        description: "Returns detailed metadata for one surface.",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  pattern_id: { type: "string" },
                },
                required: ["pattern_id"],
              },
            },
          },
        },
        responses: {
          "200": { description: "A single SurfaceMetadata object" },
          "400": { description: "Validation error (missing or unknown pattern_id)" },
        },
      },
    },
  },
  mount(router) {
    const makeCall = (tool: string, args: unknown, requestId: string, principal: Principal): ToolCall => ({
      tool,
      args,
      surface_id: SURFACE_ID,
      principal,
      request_id: requestId,
    });

    router.post("/api/tools/list_surfaces", async (ctx) => {
      const args = await ctx.jsonBody().catch(() => ({}));
      const { response } = await ctx.dispatch(
        makeCall("list_surfaces", args, ctx.get<string>("requestId") ?? "", ctx.principal),
      );
      return response;
    });

    router.post("/api/tools/get_surface", async (ctx) => {
      const args = await ctx.jsonBody().catch(() => ({}));
      const { response } = await ctx.dispatch(
        makeCall("get_surface", args, ctx.get<string>("requestId") ?? "", ctx.principal),
      );
      return response;
    });
  },
};
