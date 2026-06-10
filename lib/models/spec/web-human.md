# Human Dashboard — Website Spec

## 1. Purpose and stance

Polished dashboard for human users at `GET /app/`. Implements Strategy 2
(Hybrid steering) per `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`:

- Same data and controls as the agent console, richer presentation
- Clean + soft signals steering agents toward `/`
- WCAG 2.2 AA is a hard gate
- No build step, no framework — plain ESM + external CSS

## 2. What is imported vs built

**Imported from eloquentsurfaces:** robots.txt, sitemap.xml, llms.txt,
A2A/MCP cards, OAuth discovery, /api/surfaces, /api/openapi, link headers.

**Built here:** Dashboard UI, model cards/tables, filter sidebar, preset
pills, agent-steering notices, this spec.

## 3. Agent-steering surface

Visible footer notice: "For programmatic access, use the agent console at /".
No hidden text, no cloaking, no traps.

## 4. Layout

```
topbar    — brand, nav (Models, Presets, Workers), account menu
main
  section: Model catalog  — search bar, filter controls, card grid / table toggle
  section: Presets        — preset pills, resolution display
  section: Workers        — worker list with status badges
footer    — agent-steering notice, discovery links
```

## 5. Key differences from agent console

- Card grid for model browsing (toggleable to table)
- Capability badges on model cards (tools, reasoning, search)
- Color-coded pricing (green/yellow/red relative to filtered set)
- Preset pills as clickable quick filters
- Worker status badges (active/unhealthy/disabled)
- Responsive layout, system font, visual hierarchy

## 6. Files

```
web/human/
  index.html   — dashboard shell
  app.js       — plain ESM with richer rendering
  styles.css   — external stylesheet with CSS custom properties
```
