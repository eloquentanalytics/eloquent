# Human Dashboard — Website Spec

## 1. Purpose and stance

Polished dashboard for human users at `GET /app/`. Implements Strategy 2
(Hybrid steering) per `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md`:

- Same data and controls as the agent console, richer presentation
- Clean + soft signals steering agents toward `/`
- WCAG 2.2 AA is a hard gate
- No build step, no framework — plain ESM + external CSS

## 2. What is imported vs built

**Imported from the library (intrinsic surfaces):** robots.txt, sitemap.xml,
llms.txt, A2A/MCP cards, OAuth discovery, `/api/surfaces`, `/api/openapi`,
link headers.

**Built here:** Dashboard UI, surface cards/tables, category filter, tool
invocation panels, agent-steering notices, this spec.

## 3. Agent-steering surface

Visible footer notice: "For programmatic access, use the agent console at /".
No hidden text, no cloaking, no traps.

## 4. Layout

```
topbar    — brand, nav (Surfaces, Discovery), view toggle to /
main
  section: Surface catalog  — search bar, category filter, card grid / table toggle
  section: Tool playground  — invoke list_surfaces / get_surface with form-built JSON,
                              show pretty-printed result
footer    — agent-steering notice, discovery links
```

## 5. Key differences from agent console

- Card grid for surface browsing (toggleable to table)
- Category badges (standard / emerging / speculative) with color coding
- User-type chips (coding_agent, human, etc.) on each card
- Live filter as the user types
- Pretty-printed JSON result panels with copy buttons
- Responsive layout, system font, visual hierarchy

## 6. Files

```
src/web/human/
  index.html   — dashboard shell
  app.js       — plain ESM with richer rendering
  styles.css   — external stylesheet with CSS custom properties
```
