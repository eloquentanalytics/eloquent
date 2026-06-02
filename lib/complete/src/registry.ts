import type { ModelProfile } from "./types.js";

export class ModelRegistry {
  private readonly models: Map<string, ModelProfile>;

  constructor(profiles: ModelProfile[]) {
    this.models = new Map(profiles.map((p) => [p.model_id, p]));
  }

  resolve(modelId: string): ModelProfile | undefined {
    return this.models.get(modelId);
  }
}
