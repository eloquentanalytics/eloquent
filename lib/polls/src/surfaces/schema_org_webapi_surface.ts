import type { SurfaceRegistration } from "eloquentsurfaces";

// This surface documents the Schema.org WebAPI structured data embedded in src/static/index.html.
// The JSON-LD is added directly to the HTML <head> and includes WebAPI type, documentation,
// termsOfService, provider, and potentialAction entries.

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "schema_org_webapi_surface",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "Schema.org WebAPI structured data in landing page for search engines and agents",
    user_story:
      "As a search engine or discovery agent, I parse JSON-LD on the page to find WebAPI metadata including documentation URL, terms of service, provider, and executable actions, because structured data is more reliable than scraping HTML.",
    artifacts: ["JSON-LD: @type WebAPI in <head>"],
    detection_rule: "Page contains <script type=\"application/ld+json\"> with @type WebAPI",
    standard_refs: ["Schema.org WebAPI", "Schema.org Actions"],
  },
};
