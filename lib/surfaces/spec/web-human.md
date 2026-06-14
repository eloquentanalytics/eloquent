# Human Landing Page — Website Spec

## 1. Purpose and stance

Minimal marketing landing page for human users at `GET /app/`. Introduces the
eloquentsurfaces framework to human visitors and steers automation traffic back
to the agent console at `/`.

- Static, self-contained — one HTML file, one ESM module, all CSS inline
- No build step, no framework, no external stylesheet
- Agent-steering CTA is the primary action ("Open the agent console")

> **Status (deferred):** The original design intent was a full Hybrid-steering
> (Strategy 2) dashboard per `dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md` — same
> data and controls as the agent console with richer human presentation.
> WCAG 2.2 AA as a hard gate was part of that intent. Neither the richer
> dashboard nor the accessibility gate is implemented yet; this spec documents
> what actually ships.

## 2. What is imported vs built

**Imported from the library (intrinsic surfaces):** robots.txt, sitemap.xml,
llms.txt, A2A/MCP cards, OAuth discovery, `/api/surfaces`, `/api/openapi`,
link headers.

**Built here:** Static landing page (`src/web/human/`), this spec.

## 3. Agent-steering surface

Primary CTA button: "Open the agent console" → `/`.

Secondary steering text below the CTA: "You are viewing the human-readable
site. Switch to agent console."

Footer link bar: surface catalog (`/api/surfaces`) and llms.txt (`/llms.txt`).

No hidden text, no cloaking, no traps.

## 4. Layout

```
.wrap (max-width 760px, centred)
  h1#status        — headline (text: "Surfaces that humans and agents can both use.")
  p.lead           — one-sentence description of the framework
  a.cta            — "Open the agent console" → /
  p                — secondary steering text + link to /
  .grid            — three static feature cards (Discoverable, Invocable, Traced)
  footer           — explore links: /api/surfaces, /llms.txt
script[type=module] src="/_human/app.js"
```

No topbar, no nav, no search bar, no view toggle widget.

## 5. Three static feature cards

| Card | Heading | Body |
|---|---|---|
| 1 | Discoverable | robots.txt, sitemap.xml, llms.txt, A2A and MCP cards out of the box. |
| 2 | Invocable | Every surface maps to a typed tool call routed to your backend. |
| 3 | Traced | Each activation emits a structured telemetry event for analytics. |

Cards are in a CSS Grid with `repeat(auto-fit, minmax(220px, 1fr))` columns,
`1rem` gap.

## 6. Progressive enhancement (app.js)

`/_human/app.js` is a tiny ESM module that fetches `/api/surfaces`, counts
the returned array, and writes the count to `document.getElementById("status").dataset.surfaceCount`.
This is purely additive — failure is silent and the page is complete without it.

The module confirms that the namespaced static asset path (`/_human/`) resolves
correctly when the surfaces service serves the prebuilt distribution.

> **Status (deferred):** A richer `app.js` that drives a live surface-catalog
> browser — search input, category filter, card grid / table view toggle,
> category badges, user-type chips, copy buttons, and pretty-printed JSON
> result panels — is not yet implemented. The current module is limited to the
> surface-count data attribute described above.

## 7. Styling

All CSS is **inline** in `<style>` inside `index.html`. There is no external
`styles.css`.

Key rules:
- `font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`
- Body: `font-size: 0.875rem`, `line-height: 1.6`
- `.wrap`: `max-width: 760px`, centred with `margin: 0 auto`, `padding: 4rem 1.25rem`
- `.cta`: `background: #0366d6`, `color: #fff`, `border-radius: 6px`, `font-weight: 600`
- Dark-mode via `@media (prefers-color-scheme: dark)` — body `#111`, cards `#1a1a1a`/`#2a2a2a`, links `#6ab0f5`, CTA `#1a6bbf`
- `color-scheme: light dark` on `:root`

> **Status (deferred):** An external `styles.css` with CSS custom properties
> was planned for the full dashboard design. The shipped page uses inline CSS
> only and does not load any external stylesheet.

## 8. Files

```
src/web/human/
  index.html   — landing page shell (complete with inline CSS)
  app.js       — minimal ESM: surface-count stamp only
```

> **Status (deferred):** `styles.css` (external stylesheet with CSS custom
> properties) is not present. It was anticipated by the earlier dashboard
> design; it does not ship with the current landing page.

## 9. Fallback: renderHumanHomepage

When no prebuilt distribution is present at `src/web/human/`, the service falls
back to `renderHumanHomepage(config)` in `src/homepage.ts`. That fallback
renders a different, more data-rich page — a discovery link bar, a full surface
catalog table (pattern_id / category / description / user_types / artifacts),
and curl examples for `list_surfaces` and `get_surface`. It uses inline CSS and
no client-side JavaScript.

The fallback is **not** the shipped page. In production the prebuilt
`src/web/human/index.html` takes precedence (three-tier resolution tier 1 or 2
depending on how the host wires distributions).

> **Status (deferred):** A "self-reflection" readout showing which surfaces
> agents actively use (derived from telemetry) was proposed as a feature of
> the human dashboard. It is not present in either the prebuilt landing page
> or the `renderHumanHomepage` fallback.

## 10. Deferred features (summary)

The following items were part of the original dashboard design intent and are
explicitly deferred — not deleted. They belong in a future `surfaces_d2`
implementation task:

> **Status (deferred):** Surface catalog browser — search bar, live filter,
> category filter, card grid / table view toggle.

> **Status (deferred):** Category badges (standard / emerging / speculative)
> with color coding on each card.

> **Status (deferred):** User-type chips (coding_agent, human, etc.) on each
> catalog card.

> **Status (deferred):** Tool playground — form-built JSON invocation of
> `list_surfaces` / `get_surface`, pretty-printed result panels with copy
> buttons.

> **Status (deferred):** External `styles.css` with CSS custom properties.

> **Status (deferred):** WCAG 2.2 AA accessibility gate.

> **Status (deferred):** Self-reflection "which surfaces agents use" readout
> (telemetry-derived).
