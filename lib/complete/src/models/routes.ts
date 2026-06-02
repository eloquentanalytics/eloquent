import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { LiteLLMClient, LiteLLMModelEntry } from "../litellm/index.js";
import { errorEnvelope } from "../server.js";

export interface ModelsRouteDeps {
  litellmClient: LiteLLMClient;
  /** Key in general_settings where the model_info schema is stored */
  schemaSettingName: string;
}

// --- Zod schemas ---

const ModelInfoSchema = z
  .object({
    id: z
      .string()
      .describe(
        "Unique model identifier. Format: {access_technology}::{serving_provider}::{publisher}::{snapshot}.",
      ),
  })
  .passthrough()
  .describe(
    "Full model_info metadata from the Eloquent Registry. Includes identity, capability modes, catalog capabilities, context window, pricing, performance, and classification fields. See the Registry Model Info Guide for the complete field reference.",
  );

const ModelsResponseSchema = z
  .object({
    object: z.literal("list"),
    schema_setting_name: z
      .string()
      .describe(
        "Key in LiteLLM general_settings where the full model_info schema definition is stored.",
      ),
    model_info_schema: z
      .string()
      .optional()
      .describe(
        "Canonical TypeScript interface definition for the model_info fields on each entry. Fetched at request time from the LiteLLM proxy. Absent if the schema has not been configured on the proxy.",
      ),
    data: z.array(
      z.object({
        model_name: z
          .string()
          .describe(
            "The model identifier to use in chat completion requests.",
          ),
        model_info: ModelInfoSchema,
      }),
    ),
  })
  .describe("List of all models managed by the Eloquent Registry.");

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

const modelsRoute = createRoute({
  method: "get",
  path: "/v1/models",
  responses: {
    200: {
      content: {
        "application/json": { schema: ModelsResponseSchema },
      },
      description: "List of managed models",
    },
    502: {
      content: {
        "application/json": { schema: ErrorEnvelopeSchema },
      },
      description: "Failed to fetch models from LiteLLM",
    },
  },
});

export function registerModelsRoute(
  app: OpenAPIHono,
  deps: ModelsRouteDeps,
): void {
  app.openapi(modelsRoute, async (c) => {
    try {
      const [models, schema] = await Promise.all([
        deps.litellmClient.fetchDetailedModels({ managedOnly: true }),
        deps.litellmClient
          .fetchSchema(deps.schemaSettingName)
          .catch(() => null),
      ]);

      const schemaStr = typeof schema === "string" ? schema : undefined;

      return c.json(
        {
          object: "list" as const,
          schema_setting_name: deps.schemaSettingName,
          ...(schemaStr !== undefined ? { model_info_schema: schemaStr } : {}),
          data: models.map((m: LiteLLMModelEntry) => ({
            model_name: m.model_name,
            model_info: m.model_info,
          })),
        },
        200,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to fetch models";
      return c.json(errorEnvelope(msg, "upstream_error"), 502);
    }
  });
}
