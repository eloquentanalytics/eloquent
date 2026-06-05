export type SurfaceUserType = "human" | "coding_agent" | "browser_agent";

export interface SurfaceMetadata {
  pattern_id: string;
  category: "standard" | "emerging" | "speculative";
  user_types: SurfaceUserType[];
  description: string;
  user_story: string;
  artifacts: string[];
  detection_rule: string;
  standard_refs?: string[];
}

export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
}
