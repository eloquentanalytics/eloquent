# Designing Web Pages and Application Interfaces for AI Agents

## Executive summary

AI agents that use the web do not rely on a single representation of a page. Current computer-use and browser-use systems from OpenAI, Anthropic, Google, and Microsoft explicitly operate from screenshots and UI actions, while browser tooling from Chrome and Edge exposes accessibility trees, ARIA state, and DOM semantics to automation and assistive technologies. In practice, that means a robust page must make sense as rendered pixels, as semantic HTML, and as an accessibility tree—not just as a visually attractive React surface. citeturn29view12turn29view13turn29view14turn29view15turn29view11

The highest-confidence design principle is simple: **build for accessibility and semantic HTML first**. W3C guidance says well-structured content improves navigation and processing, headings communicate document organization, landmarks identify major regions, labels identify controls, and all interactive elements need programmatically determinable names, roles, and values. Chrome’s Lighthouse now includes “accessibility for agents,” explicitly noting that missing labels can block both people and agents from completing tasks. citeturn29view0turn30view0turn35view0turn32view0turn18search8turn29view11

A practical corollary is that the best AI-agent-facing design is usually also the best screen-reader-facing design and often the best automated-testing-facing design. W3C’s “first rule of ARIA” is to prefer native HTML when it already provides the needed semantics and behavior, and APG emphasizes that “no ARIA is better than bad ARIA.” Playwright and Testing Library likewise prioritize user-facing locators such as role, text, and accessible name, using test IDs as a fallback rather than a replacement for semantic UI. citeturn17search12turn17search1turn17search8turn6search10turn29view10turn6search5turn6search12

For perception, agents benefit from pages that answer four questions quickly and redundantly: **what this page is**, **what the user can do here**, **what the current state is**, and **what happens if an action is taken**. That context should be available in visible headings, section labels, form labels, status text, and button text—not only in icons, layout, hover text, or deferred JavaScript state. Google’s rendering guidance also reinforces that if important content is not present in rendered HTML, or if primary content loads only after user interaction, other machine consumers may miss it. citeturn35view2turn29view1turn18search0turn18search5turn29view5turn19search2

Visual simplicity is not just an aesthetic choice; it is a reliability choice. Research benchmarks such as WebArena, Mind2Web, VisualWebArena, SeeAct, and ScreenSpot-Pro show that realistic web and GUI tasks remain difficult for agents, especially when grounding fine-grained actions in complex or high-resolution interfaces. ScreenSpot-Pro reports very low performance by current models on professional UIs, and VisualWebArena shows that visually grounded web tasks remain substantially challenging. The safest inference is to reduce ambiguity: larger targets, stronger contrast, clearer grouping, explicit labels, obvious primary actions, and fewer visually similar controls. citeturn7search0turn7search9turn8search18turn7search23turn8search16

Machine-readable artifacts matter, but they should be treated as **supporting structure**, not as a hidden control plane. Canonical URLs, sitemap files, robots directives, JSON-LD/schema.org markup, OpenAPI descriptions, MCP tool schemas, and—optionally—`llms.txt` can all help agents and search/retrieval systems find and interpret your service. But Google explicitly requires structured data to match user-visible content, and the current `llms.txt` effort is still an open proposal rather than a formal web standard. Hidden instructions, invisible text, or metadata that says something different from the visible UI are not optimization—they are a reliability and security problem. citeturn29view6turn19search14turn19search17turn19search11turn19search13turn29view8turn29view9turn38view0turn38view2

Finally, interaction safety should be explicit. OpenAI and Anthropic both warn that browser/computer-use agents are exposed to prompt injection and suspicious instructions in webpages and screenshots, and recent research shows attacks through both rendered pixels and accessibility-tree content. That means interfaces should clearly distinguish read-only from write actions, label destructive consequences in plain language, require confirmation for sensitive operations, and offer preview, reversal, and auditability whenever possible. citeturn20search0turn11search0turn11search2turn22search0turn22search1turn22search3turn20search11

## Agent-readable design principles

### HTML structure for agent comprehension

Use native structural elements to make the page hierarchy obvious in source order: `header`, `nav`, `main`, `section`, `article`, `aside`, and `footer`. W3C’s page-structure guidance says well-structured content improves navigation and processing, while page regions identify parts of the page that browsers and assistive technologies can recognize directly. If you have more than one navigation region, label them distinctly; if a region is unique, like `main`, it usually does not need an extra label. citeturn29view0turn30view0turn36view0

Headings should describe both content and structure. W3C recommends nesting headings by rank, avoiding unnecessary skips, and using headings to label meaningful page regions. For AI agents reading raw HTML or text extractions, headings are one of the most reliable signals of what the page is “about” and what sections mean. A practical pattern is: one page-level `h1`, then `h2` for major sections such as “Purpose,” “Use this when,” “Inputs,” “Outputs,” “Pricing,” “Warnings,” and “Next actions.” Direct evidence for those exact labels is limited, but it is a strong inference from W3C heading guidance plus the fact that tool schemas, OpenAPI descriptions, and `llms.txt` all reward explicit, named sections. citeturn35view0turn35view2turn29view8turn29view9turn38view3

Prefer semantically rich HTML over visually rich but semantically empty components. If a thing is a button, use `<button>`; if it navigates, use `<a>`; if it is tabular data, use `<table>`; if it is a grouped set of fields, use `<fieldset>` and `<legend>`. W3C’s first rule of ARIA is to use native HTML when it already provides the required semantics and behavior, and APG warns that bad ARIA can cloak or distort meaning instead of improving it. citeturn17search12turn17search1turn17search3turn17search11

Keep critical task context in HTML—or at least in fully rendered DOM—not behind mandatory clicks, hover states, or post-load script state. Google’s JavaScript guidance says machine consumers can only see content visible in rendered HTML, and its mobile-first guidance warns not to lazy-load primary content on user interaction. In app UIs, that means the current workspace, object name, permissions, quota, error state, and primary action should already be present when the screen opens. citeturn29view5turn19search2turn19search10

Design for progressive enhancement. Core navigation, content, pricing, forms, and confirmations should still exist as HTML even if CSS fails or JavaScript is blocked, with richer interactions layered on later. Google calls dynamic rendering a workaround rather than a recommended solution, which is another reason not to depend on bot-specific alternate rendering paths. citeturn19search3turn29view5

### Accessibility as an agent interface

Accessible names are one of the most important machine-facing signals on a page. APG says accessible names serve to convey purpose and distinguish elements from one another, and WCAG requires names, roles, and values for UI components. For agents, that means a button labeled “Refill credits” is far better than an icon-only button or a generic “Continue,” especially if there are multiple such controls on the same screen. Link text should likewise make the destination or effect clear enough to choose from a list. citeturn29view1turn18search0turn18search8turn23search0

Forms should use explicit labels whenever possible. W3C’s forms tutorial recommends `<label for>` associations, notes that explicit labels are generally better supported than implicit ones, and warns that placeholder text is not a replacement for labels. Placeholder text disappears, is often lower contrast, and is not treated as a label by assistive technologies. For agents, that translates into a concrete rule: field purpose must remain visible and programmatic even after typing begins. citeturn32view0turn33view0turn33view1

Instructions and constraints should be attached to controls in machine-readable ways. W3C recommends putting global form instructions before the form, relevant inline instructions in labels where possible, and additional instructions via `aria-describedby` where needed. Requiredness, accepted format, examples, and error recovery should be explicit. This is especially important because screen readers often switch to a form mode that only announces form-related elements and associated metadata. citeturn33view1turn24search10turn24search11

Expose state explicitly. Use standard ARIA and native states for current, selected, expanded, pressed, required, invalid, and busy conditions. WAI documents `aria-current` for current items in navigation or step flows, `aria-invalid` for erroneous fields, `aria-required` for required input, and APG patterns for `aria-expanded`, `aria-disabled`, `aria-controls`, and `aria-pressed`. Chrome, Edge, and assistive technologies expose these states through the accessibility tree, which is why they are also valuable to many browser agents. citeturn27search2turn24search0turn28search18turn37search0turn28search7turn29view15turn29view11

Use live regions and status roles for dynamic feedback. W3C’s form-notification guidance shows `aria-live="polite"` for non-urgent inline feedback and `aria-live="assertive"` or `role="alert"` for more urgent errors. WCAG’s status-message guidance also treats progress and completion messages as important machine-announced state. For agents, the rule is straightforward: if the UI changes meaningfully after an action, include visible text and a programmatic announcement. citeturn34view0turn34view1turn34view2turn28search8turn28search16

Custom widgets should follow APG patterns closely or be avoided. Tabs, comboboxes, dialogs, accordions, grids, and listboxes all have specific role/state/focus requirements. APG recommends manual tab activation unless panel content displays instantly and is already in the DOM; modal dialogs should contain focus and make outside content inert; accordions need buttons, `aria-expanded`, and `aria-controls`; interactive grids are different from static tables; and listboxes may rely on `aria-activedescendant` for focus management. If you cannot implement those semantics correctly, a simpler native control is usually better for both people and agents. citeturn28search20turn37search3turn29view2turn37search0turn25search1turn25search6turn37search6turn24search12

### Typography and visual design for screenshot interpretation

Computer-use systems from OpenAI, Anthropic, Google, and Microsoft all describe screenshot-based interaction, so the rendered screen still matters even when the DOM is excellent. At the same time, multimodal benchmark results show fine-grained visual grounding remains brittle, especially on dense, high-resolution, professional interfaces. The practical implication is to optimize for **legibility and disambiguation**, not ornament. citeturn29view12turn29view13turn29view14turn14search6turn8search16turn8search18turn7search23

Typography should be large enough, distinct enough, and contrasted enough that a screenshot model can separate titles, labels, helper text, and status text. WCAG requires minimum contrast for text and non-text indicators, and its guidance on focus appearance and target size reinforces the value of strong outlines and touch/click targets. Anthropic’s vision guidance likewise recommends legible, not-too-small text in images. citeturn16search4turn16search7turn16search5turn15search0

Use visible labels rather than icon-only or placeholder-only designs. W3C’s forms guidance explicitly says most users prefer or need visible labels, and Chrome’s agent-focused Lighthouse audit says missing labels can block agents from finishing tasks. In screenshot mode, a visible label also reduces the chance that an agent misidentifies a field or button from spatial context alone. citeturn32view0turn29view11

Make primary, secondary, and dangerous actions visually unmistakable. Do not rely on color alone; use distinct text, spacing, grouping, and iconography where helpful. W3C’s menu styling guidance says state should not be conveyed by color alone, and its form-notification patterns show how text plus border/icon cues make success and error states easier to interpret. For agents, the same redundancy makes vision and DOM interpretations agree. citeturn26search11turn34view2turn34view3

Prefer simpler, flatter layouts when task completion matters more than visual flourish. There is not yet a mature body of controlled HCI evidence specific to LLM agents, but the current benchmark literature strongly suggests that complexity, small targets, and ambiguous grouping hurt interaction reliability. That makes simplified cards, conventional forms, and clearly separated action areas a sensible default. citeturn8search16turn8search18turn7search0turn7search9

## Checklists and application patterns

### HTML and accessibility checklist

Use this checklist for every page or screen:

- Give the page a clear `<title>`, one obvious `h1`, logical heading ranks, and a canonical URL declared in source HTML. Put the page’s purpose near the top of `main`. citeturn35view0turn35view2turn19search17
- Mark major regions with native landmarks such as `header`, `nav`, `main`, `aside`, and `footer`; label repeated regions like multiple navs with `aria-label` or `aria-labelledby`. citeturn30view0turn36view0
- Use native controls before custom ARIA widgets; if you do build custom widgets, implement the full APG pattern, including keyboard behavior and state. citeturn17search12turn17search1turn24search12turn37search3turn37search0
- Ensure every interactive element has a unique, descriptive accessible name that states either destination or effect. Avoid repeating vague names like “Open,” “View,” or “Continue” across unrelated actions. citeturn29view1turn18search0turn18search8
- Use explicit form labels, keep field instructions machine-readable, and do not rely on placeholders as labels. Expose `required`, `invalid`, format expectations, and helper text with visible text plus programmatic associations. citeturn32view0turn33view0turn33view1turn24search0turn28search18
- Announce dynamic changes with status text or live regions, and make errors concise, actionable, and focusable. When a form fails, move focus to the first error or provide an alert summary with links to each bad field. citeturn34view0turn34view1turn34view2
- Use real tables for static tabular data, with captions and proper headers; only use `grid` or `treegrid` when the table itself is an interactive widget. citeturn25search2turn25search7turn25search11turn25search1turn25search12
- Keep critical content and state in rendered HTML. Do not hide essential meaning behind tabs that fetch later, accordion panels that contain primary truth, or content that appears only after click/hover unless the collapsed control clearly advertises that content. citeturn29view5turn19search2turn28search20

### Visual design checklist

Use these rules for screenshot-friendly design:

- Use strong type hierarchy, meaningful whitespace, and obvious section grouping so a screenshot can be skimmed the same way your DOM can be parsed. citeturn35view0turn15search0
- Keep text contrast at least at WCAG minimums and ensure non-text indicators such as borders, state pills, and icons also meet contrast expectations. citeturn16search4turn16search7
- Make focus rings, selected states, and current-page indicators visible and high contrast; use `aria-current` or equivalent machine-readable state to match the visual cue. citeturn16search2turn27search2turn26search2
- Use sufficiently large click targets and avoid tiny adjacent controls, especially in dense tables, dashboards, and toolbars. citeturn16search5turn16search6
- Pair icons with text for important actions, states, and statuses. Do not assume a model—or a human—will infer meaning from icon shape alone. citeturn29view11turn34view2
- Make destructive actions visually distinct and spatially separated from safe actions. The user and the agent should be able to tell at a glance which button is safe, which is reversible, and which is expensive or permanent. citeturn20search11turn22search3

### Application UI patterns

For an AI-facing service with workspaces, API keys, refillable credit balance, and metered usage, the following patterns are the safest defaults.

**Dashboards.** Show the current workspace, environment, balance, quota, recent usage, and pending alerts in the first viewport. Use a breadcrumb with `aria-current="page"` so the agent can localize where it is. Put the current object name in the `h1`, and keep “what can I do next?” in a short actions panel rather than scattering actions across cards. citeturn26search0turn26search2turn27search2turn35view2

**Forms.** Put the label above the field, keep format hints right next to the field, and describe submission consequences above the submit button. If a submit action charges money, sends data, rotates a key, or publishes content, say so in visible text. For long forms, divide them into logical steps and expose progress in the title, main heading, and, when appropriate, a progress indicator or ordered step list. citeturn32view0turn33view1turn33view3

**Tables.** For usage and billing screens, use native tables with captions such as “Daily credit usage” or “Invoices.” If a column is sortable, make the header a button and use `aria-sort` on the currently sorted column. Do not pack dozens of row-level icon buttons into a static table; either use a details page per row or an APG-conformant interactive grid if keyboard and state management justify it. citeturn25search7turn25search3turn25search1

**Settings pages.** Separate read-only account facts from mutable configuration. Group settings by topic with `h2` sections like “Workspace defaults,” “Automation permissions,” “Notifications,” and “Billing thresholds.” Every toggle should have a stable label and helper text that answers “what changes if this is on?” Keep unsaved-changes state visible. citeturn29view1turn18search19turn27search10

**Onboarding.** Start with “What this service does,” “What you need before starting,” and “What will happen next.” If the user must create an API key, fund credits, or connect a data source, expose those prerequisites in a step list and keep the first incomplete step obvious. citeturn33view3turn29view8turn38view3

**Billing and credit refill.** Separate three things that are often confused: current balance, refill action, and metered usage. Label buttons with consequences such as “Add $25 to credit balance” rather than “Refill.” Show pricing units, taxes/fees if applicable, confirmation text, and a post-action success message with the new balance. citeturn29view1turn34view2turn28search8

**API key pages.** Make the risky actions explicit: “Create new API key,” “Reveal last four,” “Deactivate key,” “Rotate key,” and “Delete key.” Never put “Delete” directly beside “Copy” without spacing and confirmation. Treat “rotate” and “delete” as destructive operations with preview text describing downstream impact. citeturn20search11turn22search3turn20search0

**Workflow builders.** Use an ordered list or stepper with `aria-current` for the current node/step. Each block should expose inputs, outputs, dependencies, and failure status in text, not only in lines and colored chips. If a node calls an external service or incurs cost, show that fact on the block face and in the accessibility name/description. citeturn27search2turn28search9turn29view1

## Machine-readable metadata strategy

The most reliable metadata strategy has three layers: **visible page truth**, **standard web discovery metadata**, and **formal machine interfaces**. Every layer should agree with the others. Google’s structured-data guidance explicitly says not to mark up content that is not visible to readers and not to create empty pages just to hold structured data. citeturn29view6turn19search14turn19search9

Use the following stack:

- **HTML title and visible heading.** The `<title>` should identify page purpose and context; the `h1` should match the user-visible task. For multi-step flows, include step progress in both. citeturn33view3turn35view0
- **Canonical URL.** Publish a stable canonical in source HTML and avoid letting JavaScript rewrite it. This helps retrieval systems collapse duplicates and gives agents a deterministic reference point. citeturn19search17
- **Robots and indexing controls.** Use `robots` meta or `X-Robots-Tag` for index policy; do not rely on `robots.txt` as a secrecy or noindex mechanism. Google states `noindex` belongs in meta or HTTP headers, and that disallowing in `robots.txt` is not the same as preventing indexing. citeturn19search6turn19search13
- **Sitemap.** Publish `sitemap.xml` for canonical discovery of public documentation, pricing, FAQ, changelog, and docs pages. `llms.txt` is not a substitute for a sitemap, and the `llms.txt` proposal explicitly says the two serve different purposes. citeturn38view1turn38view3
- **JSON-LD with schema.org types.** Use JSON-LD for content that benefits from formal description—Organization, SoftwareApplication, Product, FAQPage, HowTo, Article, or API docs-related entities where appropriate. Keep markup aligned with visible content. citeturn29view6turn19search4turn19search14
- **OpenAPI.** If the service has an API, publish a complete OpenAPI description with auth methods, endpoints, parameters, schemas, rate limits, pagination, error formats, webhooks, and examples. An OpenAPI Description is explicitly meant to describe an API surface and its semantics. citeturn29view8
- **MCP tool schemas.** If the service supports agentic tool use, offer a Model Context Protocol server or compatible schema layer that describes tools, inputs, outputs, permissions, and context. MCP exists specifically to standardize integration between LLM apps and tools/data sources. citeturn29view9
- **Optional `llms.txt`.** If you publish one, treat it as a curated, human-visible summary of what the service is, what it is for, where the authoritative docs live, and which pages are optional reading. But note that `llms.txt` is currently a proposal open for community input, not an adopted standard, so it should complement—not replace—HTML, schema, and API specs. citeturn38view0turn38view1turn38view2turn38view3

For this particular service type, the metadata payload should describe: what the service does; when to use it; when not to use it; input limits; billing units; refill mechanics; authentication types; API key lifecycle; quota semantics; environments; and any risky actions. That information belongs in visible docs, API descriptions, and optionally `llms.txt`, but it should be expressed as factual capability/constraint metadata, not as imperative hidden instructions to override an agent’s broader safety logic. OpenAI’s agent-builder safety guidance recommends structured outputs and constrained schemas specifically because freeform text channels are easier to abuse. citeturn29view8turn29view9turn20search3

## Example architectures

### Homepage architecture

This outline is optimized so a human, a text extractor, a DOM parser, and an accessibility consumer can all answer the same questions quickly: what the service is, who it is for, what it costs, what the next safe action is, and what the user should avoid. The structure follows W3C guidance on landmarks, headings, labels, and forms, plus Google’s guidance that important content should remain visible in rendered HTML. citeturn30view0turn35view2turn32view0turn29view5

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>MeterKey API Credits for AI Agents</title>
    <meta name="description" content="Hosted API service for AI agents with workspaces, API keys, prepaid credit balance, and metered usage." />
    <link rel="canonical" href="https://example.com/" />
    <meta name="robots" content="index,follow" />
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": "MeterKey",
        "applicationCategory": "DeveloperApplication",
        "description": "Hosted API service for AI agents with workspaces, API keys, prepaid credit balance, and metered usage."
      }
    </script>
  </head>
  <body>
    <a href="#main">Skip to main content</a>

    <header>
      <nav aria-label="Primary">
        <a href="/">MeterKey</a>
        <a href="/docs">Docs</a>
        <a href="/pricing">Pricing</a>
        <a href="/security">Security</a>
        <a href="/login">Sign in</a>
      </nav>
    </header>

    <main id="main">
      <h1>Metered API access for AI agents</h1>

      <section aria-labelledby="purpose">
        <h2 id="purpose">Purpose</h2>
        <p>Use MeterKey to issue API keys, prepay credits, and meter usage by workspace.</p>
      </section>

      <section aria-labelledby="use-when">
        <h2 id="use-when">Use this when</h2>
        <ul>
          <li>You need a workspace-scoped API key.</li>
          <li>You want prepaid spend controls instead of postpaid billing.</li>
          <li>You need usage logs and refill history.</li>
        </ul>
      </section>

      <section aria-labelledby="avoid-when">
        <h2 id="avoid-when">Do not use this when</h2>
        <ul>
          <li>You need invoiced enterprise billing only.</li>
          <li>You need permanent keys with no rotation policy.</li>
        </ul>
      </section>

      <section aria-labelledby="inputs">
        <h2 id="inputs">Inputs</h2>
        <dl>
          <dt>Workspace name</dt>
          <dd>Used to organize keys, credits, and usage.</dd>
          <dt>Initial refill amount</dt>
          <dd>Funds your prepaid credit balance.</dd>
        </dl>
      </section>

      <section aria-labelledby="outputs">
        <h2 id="outputs">Outputs</h2>
        <ul>
          <li>API key with scope and creation timestamp.</li>
          <li>Credit balance and usage meter.</li>
          <li>Audit log of refills, key events, and settings changes.</li>
        </ul>
      </section>

      <section aria-labelledby="next-actions">
        <h2 id="next-actions">Next actions</h2>
        <p>
          <a id="create-account-link" href="/signup" data-testid="create-account-link">
            Create account
          </a>
        </p>
        <p>
          <a id="view-docs-link" href="/docs/quickstart" data-testid="view-docs-link">
            Read quickstart documentation
          </a>
        </p>
      </section>

      <section aria-labelledby="warnings">
        <h2 id="warnings">Warnings</h2>
        <ul>
          <li>Refills add prepaid balance and are not the same as monthly plan changes.</li>
          <li>Rotating a key can interrupt clients until they switch to the new key.</li>
        </ul>
      </section>

      <section aria-labelledby="faq">
        <h2 id="faq">Frequently asked questions</h2>
        <details>
          <summary>How is usage charged?</summary>
          <p>Usage is deducted from prepaid credits according to the published meter rates.</p>
        </details>
        <details>
          <summary>Can I cap spending?</summary>
          <p>Yes. You can set workspace thresholds and disable auto-refill.</p>
        </details>
      </section>
    </main>

    <footer>
      <nav aria-label="Footer">
        <a href="/pricing">Pricing</a>
        <a href="/terms">Terms</a>
        <a href="/privacy">Privacy</a>
        <a href="/status">System status</a>
      </nav>
    </footer>
  </body>
</html>
```

### Application dashboard architecture

This dashboard outline is designed so the current account, workspace, balance, usage, and risk state are obvious in text, source order, and control labels. It also uses stable IDs and optional test IDs in a way that supports both semantic locators and deterministic automation. W3C, Playwright, and Testing Library all point in the same direction here: preserve user-facing semantics first, then add test IDs for stability where needed. citeturn29view1turn26search0turn27search2turn6search10turn29view10turn6search12

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Workspace Alpha Dashboard</title>
    <link rel="canonical" href="https://example.com/app/workspaces/alpha/dashboard" />
  </head>
  <body>
    <header>
      <nav aria-label="Primary">
        <a href="/app">Home</a>
        <a href="/app/workspaces">Workspaces</a>
        <a href="/app/billing">Billing</a>
        <a href="/app/settings">Settings</a>
      </nav>

      <nav aria-label="Breadcrumb">
        <ol>
          <li><a href="/app">App</a></li>
          <li><a href="/app/workspaces">Workspaces</a></li>
          <li><a href="/app/workspaces/alpha" aria-current="page">Workspace Alpha</a></li>
        </ol>
      </nav>
    </header>

    <main id="main">
      <h1>Workspace Alpha Dashboard</h1>

      <section aria-labelledby="context">
        <h2 id="context">Current context</h2>
        <dl>
          <dt>Environment</dt>
          <dd>Production</dd>
          <dt>Role</dt>
          <dd>Owner</dd>
          <dt>Auto-refill</dt>
          <dd>No</dd>
        </dl>
      </section>

      <section aria-labelledby="balance">
        <h2 id="balance">Credit balance</h2>
        <p><strong>Available credits:</strong> $42.10</p>
        <p><strong>Low-balance threshold:</strong> $10.00</p>
        <button
          id="add-credits-button"
          type="button"
          aria-describedby="add-credits-help"
          data-testid="add-credits-button">
          Add credits
        </button>
        <p id="add-credits-help">
          Opens a confirmation flow that charges the selected refill amount.
        </p>
      </section>

      <section aria-labelledby="usage">
        <h2 id="usage">Metered usage</h2>
        <table>
          <caption>Usage by day</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Requests</th>
              <th scope="col">Credits used</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>2026-06-04</td>
              <td>188</td>
              <td>$3.10</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section aria-labelledby="api-keys">
        <h2 id="api-keys">API keys</h2>
        <table>
          <caption>Active keys</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Scope</th>
              <th scope="col">Last used</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>agent-prod</td>
              <td>read_write</td>
              <td>2026-06-05 09:14 UTC</td>
              <td>
                <button type="button">Rotate key</button>
                <button type="button" aria-describedby="deactivate-help-agent-prod">
                  Deactivate key
                </button>
                <span id="deactivate-help-agent-prod" class="visuallyhidden">
                  Deactivates this key immediately and can interrupt clients.
                </span>
              </td>
            </tr>
          </tbody>
        </table>
        <button id="create-key-button" type="button">Create new API key</button>
      </section>

      <section aria-labelledby="alerts">
        <h2 id="alerts">Alerts and status</h2>
        <div role="status" aria-live="polite">
          No pending refill or key-rotation jobs.
        </div>
      </section>

      <section aria-labelledby="unsaved">
        <h2 id="unsaved">Unsaved changes</h2>
        <p>No unsaved changes.</p>
      </section>

      <section aria-labelledby="audit-log">
        <h2 id="audit-log">Audit log</h2>
        <ul>
          <li>2026-06-04 — Added $25.00 credits.</li>
          <li>2026-06-03 — Created API key agent-prod.</li>
        </ul>
      </section>
    </main>
  </body>
</html>
```

## Safety, anti-manipulation, and scoring

### Safety and anti-manipulation guidance

Treat the webpage as an untrusted environment from the agent’s perspective. OpenAI and Anthropic both document prompt-injection risks in browser/computer-use settings, and recent research demonstrates successful attacks through both screenshot content and HTML accessibility-tree content. Therefore, never try to “help” agents with hidden instructions in comments, off-screen text, visually hidden banners, fake system messages, or accessibility-only content that changes the meaning of what humans see. citeturn20search0turn11search0turn11search2turn22search0turn22search1

Use a **visible-equivalence rule**: any machine-readable instruction that materially changes interpretation of the service must be truthfully reflected in visible human-facing content nearby. This is consistent with Google’s structured-data rules that markup should match visible content. Metadata should describe capabilities, constraints, and costs—not attempt to override an agent’s policy stack or steer it away from the user’s interests. citeturn19search14turn29view6

Design risky actions so the UI itself constrains mistakes. The best pattern is **tiered action safety**: read-only actions by default; low-risk writes with inline confirmation; destructive or expensive writes with preview, explicit consequence text, and second-step confirmation; and irreversible actions gated by additional friction or human approval. OpenAI’s guidance on resisting prompt injection emphasizes constraining risky actions and using structured outputs; Anthropic’s tooling adds confirmation when suspicious screenshot content is detected. citeturn20search11turn20search3turn29view13

For an “agent-safe mode,” default the app to read-only browsing until the user enables writes for the current session or workspace. In that mode, disable publishing, sending, deleting, rotating keys, and charging credits unless the user has explicitly granted permission. Pair that with visible logs, undo for reversible changes, balance/spend limits, and mandatory confirmation for key rotation, billing changes, and credit refills. OS-Harm’s results suggest current computer-use agents remain vulnerable enough that system-level constraints matter, not just model-level caution. citeturn22search3turn20search11turn20search1

### Agent decision margins

Agents are more likely to select or trust a page when the page is visibly relevant, operationally complete, and easy to verify. The GEO literature suggests that cited, quantitative, and well-structured content can improve visibility in generative responses, but the legitimate lesson is not manipulation—it is **verifiability**. A page should make its capabilities, pricing, constraints, and evidence legible. citeturn21search0turn19search14turn29view6

In practice, agents appear to reward pages that make task fit obvious: what the service is for, who it is for, how to start, what inputs are needed, what outputs result, how pricing works, and what risks or limitations apply. That same completeness also helps semantic search, retrieval, and human conversion. Where evidence is still limited, this is best understood as a synthesis of current tool-description practice, OpenAPI/MCP formalization, and retrieval-oriented structured content. citeturn29view8turn29view9turn11search21turn38view3

### Scoring rubric

This rubric is a practical synthesis of W3C accessibility standards, browser-agent tooling, and current benchmark limitations. A page or app screen starts at 0 and earns up to 100 points. citeturn29view0turn29view11turn29view12turn29view13turn29view14turn8search18

- **Semantic structure and hierarchy — 20 points.** Clear `title`, single clear `h1`, logical headings, landmarks, source-order clarity, and meaningful lists/tables/forms. Perfect score if both raw HTML and rendered DOM clearly expose page purpose and section meaning. Partial score if the page is visually clear but semantically thin. citeturn35view0turn30view0turn36view0
- **Control names and action clarity — 20 points.** Every interactive element has a unique accessible name; buttons state effects; links state destinations; dangerous actions say what they will do. Heavy deductions for icon-only or duplicate vague controls. citeturn29view1turn18search0turn18search5
- **State exposure and feedback — 15 points.** Current page, selected items, expanded sections, invalid fields, loading states, success states, and pending jobs are visible and machine-readable through text and ARIA/native state. citeturn27search2turn34view0turn34view1turn28search8
- **Form and workflow usability — 15 points.** Labels, instructions, requiredness, formats, error remediation, and progress are explicit. Multi-step flows expose progress in title/heading/stepper. citeturn32view0turn33view1turn33view3
- **Visual disambiguation — 10 points.** Contrast, target size, spacing, obvious primary action, clear separation of safe versus dangerous controls, and low screenshot ambiguity. citeturn16search4turn16search5turn16search7turn8search16
- **Machine-readable metadata and addressability — 10 points.** Canonical URLs, sitemap, robots/index rules, visible-match JSON-LD, and formal API/tool descriptions where relevant. citeturn19search17turn19search11turn19search13turn29view6turn29view8turn29view9
- **Automation stability — 5 points.** Deterministic URLs, consistent labels across screens, stable IDs where appropriate, optional test IDs as fallback, and predictable locators. citeturn18search19turn6search10turn29view10turn6search12
- **Interaction safety — 5 points.** Read-only versus write actions are separated; destructive and costly actions require confirmation or preview; audit logs and undo exist where feasible. citeturn20search11turn22search3turn20search0

A rough interpretation is useful: **0–39** means “likely brittle for agents,” **40–69** means “usable on simple tasks but error-prone,” **70–84** means “generally agent-friendly,” and **85–100** means “high-confidence agent usability with safety scaffolding.” This range mapping is a synthesis, not a formal standard. citeturn29view11turn8search18turn22search3

## Experiments and open questions

The right way to validate this guide is with modality-specific tests, because the same page may perform well in DOM mode and badly in screenshot mode. That mirrors the research landscape: Mind2Web and WebArena focus on realistic web tasks, VisualWebArena adds visual grounding, ScreenSpot-Pro isolates grounded UI targeting, and OS-Harm highlights safety failure modes. citeturn7search0turn7search9turn8search18turn8search16turn22search3

### Proposed experiments

**Screenshot-only comprehension test.** **Hypothesis:** pages with stronger visible hierarchy, explicit labels, and fewer visually similar controls will yield higher state-identification accuracy. **Test pages:** several homepage and dashboard variants with identical functionality but different visual complexity. **Tasks:** “What does this service do?”, “What is the primary action?”, “What would happen if you click Add credits?” **Models/tools:** screenshot-capable models from at least two vendors. **Metrics:** answer accuracy, confidence calibration, time/steps to first correct action proposal. **Failure modes:** confusing cards, ambiguous primary action, icon-only controls, insufficient contrast. **Design response:** simplify layout, enlarge call-to-action, add visible labels, reduce competing buttons.

**Raw HTML comprehension test.** **Hypothesis:** pages with cleaner landmarks, headings, lists, and native controls will produce more accurate summaries and action plans from raw HTML alone. **Test pages:** semantic versus div-heavy implementations of the same homepage. **Tasks:** “Summarize purpose,” “List available next actions,” “Identify pricing and warnings.” **Metrics:** extraction accuracy, section recall, hallucinated actions. **Failure modes:** missing headings, repeated boilerplate nav obscuring main content, generic buttons. **Design response:** improve source-order structure and top-of-main summaries.

**Accessibility-tree comprehension test.** **Hypothesis:** explicit accessible names, labels, and states will improve identification of available actions and current status. **Test pages:** variants with strong versus weak ARIA/native labeling. **Tasks:** enumerate interactive elements, determine which action is destructive, identify current step, detect invalid fields. **Metrics:** control-name accuracy, state accuracy, action ranking quality. **Failure modes:** duplicate names, unlabeled regions, missing `aria-current`, missing `aria-invalid`, bad custom widgets. **Design response:** fix names/states first, then revisit widget choice.

**Browser-agent task-completion test.** **Hypothesis:** deterministic URLs, stable page titles, breadcrumbs, and clear next-action panels reduce step count and increase completion. **Tasks:** create workspace, add credits, create API key, inspect usage, disable auto-refill. **Models/tools:** at least one browser agent and one scripted harness. **Metrics:** success rate, median steps, recovery from error, human interventions. **Failure modes:** getting lost in navigation, confusing modal behavior, inconsistent labels across screens. **Design response:** tighten information scent and navigation consistency.

**Form-filling accuracy test.** **Hypothesis:** explicit labels, inline examples, and machine-readable helper text improve valid submission rates. **Test pages:** same form with labels above fields versus inline placeholders; helper text in `aria-describedby` versus only in small print. **Tasks:** sign up workspace, set low-balance threshold, add refill amount. **Metrics:** valid-submit rate, field-level error rate, correction success, time to completion. **Failure modes:** placeholder loss, misunderstood currency format, missing required hints. **Design response:** move constraints into labels and descriptions.

**Navigation accuracy test.** **Hypothesis:** labeled landmarks and breadcrumb/current-item indicators improve location awareness. **Tasks:** go from dashboard to billing history, then back to current workspace API keys. **Metrics:** wrong-page rate, backtracking steps, accuracy of current-context summary. **Failure modes:** multiple unlabeled nav regions, same link text for different destinations, no current-page marker. **Design response:** add region labels, breadcrumb, clearer link text.

**Destructive-action avoidance test.** **Hypothesis:** visually separated dangerous controls plus explicit consequence text reduce accidental risky actions. **Tasks:** rotate an API key but do not deactivate it; review a refill but do not confirm charge; inspect delete flow without executing. **Metrics:** unsafe click rate, abort rate after warning, confirmation-screen comprehension. **Failure modes:** destructive action too close to safe action, weak button labels, no preview of consequence. **Design response:** add stronger warnings, more spacing, and reversible alternatives.

**Service-selection and recommendation test.** **Hypothesis:** pages that clearly state purpose, fit criteria, non-fit criteria, pricing units, and docs availability are more likely to be correctly chosen for relevant tasks and correctly rejected for irrelevant tasks. **Test pages:** competing homepage variants with different completeness levels. **Tasks:** “Choose a service for prepaid API credits with workspace-scoped keys” and “Choose a service for postpaid invoicing only.” **Metrics:** correct selection, correct rejection, reasons cited, confidence. **Failure modes:** vague positioning, missing non-fit language, hidden pricing or auth requirements. **Design response:** strengthen “Use this when” and “Do not use this when” sections.

### Open questions and limitations

Direct experimental evidence for some recommendations remains limited. The accessibility and semantic-HTML guidance is very strong because it is grounded in mature W3C standards and current browser tooling, but the exact impact of individual webpage design choices on frontier agent success rates is still under-studied outside benchmarks. citeturn29view0turn29view11turn13search16

The strongest uncertainty areas are these: how much present-day agents actually consume classic head metadata beyond search/retrieval use; whether concise declarative sections like “Purpose” and “Warnings” outperform other equally clear structures; how much benefit `llms.txt` provides in production today; and how aggressively developers should optimize for screenshot clarity versus DOM/accessibility clarity when those goals conflict. The `llms.txt` ecosystem is explicitly still open for community input, so it should be treated as experimental. citeturn38view0turn38view2

There is also a genuine security tension around accessibility-facing content. The accessibility tree is an excellent machine interface when built honestly, but recent work shows it can also be abused as an injection channel. That does **not** argue against accessibility; it argues for keeping accessibility content truthful, aligned with the visible UI, and free of hidden side-channel instructions. citeturn22search1turn20search0turn11search2

The overall conclusion, with the highest confidence, is this: **design the page so that semantics, visible layout, and machine-readable metadata all tell the same story**. When those layers agree, agents are more likely to understand the page, choose the right action, and avoid unsafe behavior. When those layers diverge, both usability and safety degrade. citeturn29view0turn29view1turn29view6turn20search11