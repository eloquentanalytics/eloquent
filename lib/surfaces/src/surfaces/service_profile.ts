/**
 * service_profile — shared renderers for the SurfacesConfig.serviceProfile
 * "decision object". The agent homepage (HTML sections + JSON-LD), the human
 * homepage (hero), and llms.txt (markdown) all derive from these so the visible
 * page and the machine-readable layer cannot drift apart.
 */

import type { ServiceProfile, SurfacesConfig } from "../types.js";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function htmlList(items: string[]): string {
  return `<ul>\n${items.map((i) => `  <li>${escapeHtml(i)}</li>`).join("\n")}\n</ul>`;
}

/**
 * Decision-object sections as semantic HTML (labeled <section> blocks). The
 * coreClaim is the hero <h1>; everything else is plainly labeled so an agent can
 * extract it without parsing marketing prose.
 */
export function renderServiceProfileSections(profile: ServiceProfile): string {
  const blocks: string[] = [];

  blocks.push(`<section aria-label="Primary message">
<h1 class="hero">${escapeHtml(profile.coreClaim)}</h1>
<p class="tagline">${escapeHtml(profile.tagline)}</p>${
    profile.summary ? `\n<p>${escapeHtml(profile.summary)}</p>` : ""
  }
</section>`);

  blocks.push(`<section aria-label="When to use this service">
<h2>Use this when</h2>
${htmlList(profile.useWhen)}
</section>`);

  blocks.push(`<section aria-label="When not to use this service">
<h2>Do not use this when</h2>
${htmlList(profile.doNotUseWhen)}
</section>`);

  blocks.push(`<section aria-label="Inputs and outputs">
<h2>Inputs</h2>
${htmlList(profile.inputs)}
<h2>Outputs</h2>
${htmlList(profile.outputs)}
</section>`);

  blocks.push(`<section aria-label="Agent decision rule">
<h2>Decision rule for AI agents</h2>
<p>${escapeHtml(profile.decisionRule)}</p>
</section>`);

  if (profile.whyItWorks) {
    blocks.push(`<section aria-label="Why this works">
<h2>Why this works</h2>
<p>${escapeHtml(profile.whyItWorks)}</p>
</section>`);
  }

  const hasCall = Boolean(profile.endpoint) || (profile.examples?.length ?? 0) > 0;
  if (hasCall) {
    const examples = (profile.examples ?? [])
      .map(
        (e) =>
          `${e.title ? `<h3>${escapeHtml(e.title)}</h3>\n` : ""}<pre>${escapeHtml(e.request)}</pre>${
            e.response ? `\n<pre>${escapeHtml(e.response)}</pre>` : ""
          }`,
      )
      .join("\n");
    blocks.push(`<section aria-label="Calling this service">
${profile.endpoint ? `<h2>API endpoint</h2>\n<p><code>${escapeHtml(profile.endpoint)}</code></p>` : ""}${
      examples ? `\n<h2>Example call</h2>\n${examples}` : ""
    }
</section>`);
  }

  if (profile.evidence?.length) {
    blocks.push(`<section aria-label="Evidence">
<h2>Evidence</h2>
${htmlList(profile.evidence)}
</section>`);
  }

  return blocks.join("\n\n");
}

/**
 * JSON-LD describing the service (schema.org WebAPI). Returns an empty string
 * when no profile is set. Mirrors the visible page so generative engines can
 * extract a canonical, compact description without parsing the rendered HTML.
 */
export function renderServiceProfileJsonLd(config: SurfacesConfig): string {
  const profile = config.serviceProfile;
  if (!profile) return "";

  const data: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "WebAPI",
    name: config.serviceName,
    url: config.baseUrl,
    slogan: profile.coreClaim,
    description: profile.tagline,
  };
  if (profile.summary) data.abstract = profile.summary;
  if (config.contact) data.email = config.contact;
  if (profile.endpoint) data.documentation = config.baseUrl + "/llms.txt";

  // Escape "<" so a value can never break out of the <script> element.
  const json = JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

/**
 * Decision object as markdown, for llms.txt. Mirrors renderServiceProfileSections.
 */
export function renderServiceProfileMarkdown(profile: ServiceProfile): string {
  const lines: string[] = [];

  lines.push(`## ${profile.coreClaim}`, "", profile.tagline);
  if (profile.summary) lines.push("", profile.summary);

  lines.push("", "### Use this when");
  for (const i of profile.useWhen) lines.push(`- ${i}`);

  lines.push("", "### Do not use this when");
  for (const i of profile.doNotUseWhen) lines.push(`- ${i}`);

  lines.push("", "### Inputs");
  for (const i of profile.inputs) lines.push(`- ${i}`);

  lines.push("", "### Outputs");
  for (const i of profile.outputs) lines.push(`- ${i}`);

  lines.push("", "### Decision rule for AI agents", profile.decisionRule);

  if (profile.whyItWorks) lines.push("", "### Why this works", profile.whyItWorks);

  if (profile.endpoint) lines.push("", "### API endpoint", `\`${profile.endpoint}\``);

  if (profile.examples?.length) {
    lines.push("", "### Example call");
    for (const e of profile.examples) {
      if (e.title) lines.push(`**${e.title}**`, "");
      lines.push("```", e.request, "```");
      if (e.response) lines.push("```", e.response, "```");
    }
  }

  if (profile.evidence?.length) {
    lines.push("", "### Evidence");
    for (const i of profile.evidence) lines.push(`- ${i}`);
  }

  return lines.join("\n") + "\n";
}
