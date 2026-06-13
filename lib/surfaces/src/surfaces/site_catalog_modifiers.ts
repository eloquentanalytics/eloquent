import type { Principal, SurfaceRegistration, ToolCall } from "../types.js";

const SURFACE_ID = "site_catalog_modifiers";

/**
 * Active surface: POST /api/tools/list_modifiers — the third catalog read tool.
 *
 * `site_tool_invocation` mounts list_surfaces + get_surface; this surface adds
 * the catalog's `list_modifiers` read endpoint, registered by createSurfacesApp
 * only when a live catalog store is wired (the registry backend has no
 * list_modifiers handler, so mounting it without a store would fail validation).
 *
 * NOT in builtinSurfaces — deployable-owned, like site_tool_invocation.
 */
export const siteCatalogModifiersSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: SURFACE_ID,
    category: "standard",
    user_types: ["coding_agent"],
    description: "HTTP endpoint listing the cross-cutting catalog modifiers",
    user_story:
      "As an agent, I POST to /api/tools/list_modifiers to read the cross-cutting aspects (content negotiation, dry-run, cost headers) stated once across the catalog, so I know which modifiers ride on the surfaces I invoke.",
    artifacts: ["POST /api/tools/list_modifiers"],
    detection_rule: "POST request to /api/tools/list_modifiers",
  },
  tools: ["list_modifiers"],
  openapi: {
    "/api/tools/list_modifiers": {
      post: {
        summary: "List the cross-cutting catalog modifiers",
        description: "Returns the modifiers stated once across the catalog. Default exposure: live.",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  exposure: {
                    type: "string",
                    enum: ["reserve", "experiment", "live", "deprecated", "all"],
                  },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Array of Modifier objects" } },
      },
    },
  },
  mount(router) {
    const makeCall = (args: unknown, requestId: string, principal: Principal): ToolCall => ({
      tool: "list_modifiers",
      args,
      surface_id: SURFACE_ID,
      principal,
      request_id: requestId,
    });

    router.post("/api/tools/list_modifiers", async (ctx) => {
      const args = await ctx.jsonBody().catch(() => ({}));
      const { response } = await ctx.dispatch(
        makeCall(args, ctx.get<string>("requestId") ?? "", ctx.principal),
      );
      return response;
    });
  },
};
