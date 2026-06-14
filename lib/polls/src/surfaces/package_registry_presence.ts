import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "package_registry_presence",
    category: "standard",
    user_types: ["human", "coding_agent"],
    description: "NPM-publishable TypeScript SDK and CLI package at packages/eloquentpolls with proper package.json configuration",
    user_story:
      "As an integrator agent or build pipeline, I depend on the published npm package so I pull versioned artifacts from the registry instead of vendoring source, because semver and install metadata matter for repeatable deploys.",
    artifacts: ["packages/eloquentpolls/package.json"],
    detection_rule: "SDK installed via npm install eloquentpolls",
  },
};
