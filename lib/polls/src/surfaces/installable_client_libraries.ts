import type { SurfaceRegistration } from "eloquentsurfaces";

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "installable_client_libraries",
    category: "standard",
    user_types: ["coding_agent"],
    description: "TypeScript SDK package wrapping the REST API with EloquentPoll class providing poll(), getResult(), getBalance()",
    user_story:
      "As a TypeScript agent or service, I import the SDK so I get typed methods and shared error handling, because that reduces bad URLs, headers, and JSON shapes compared to raw fetch.",
    artifacts: ["packages/eloquentpolls/src/index.ts", "packages/eloquentpolls/src/types.ts", "packages/eloquentpolls/package.json"],
    detection_rule: "Poll requests with User-Agent containing eloquentpolls",
  },
};
