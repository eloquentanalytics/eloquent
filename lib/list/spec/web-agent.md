# Agent Console — Website Spec

The root of the **agent-facing** list website. This directory
(`src/web/agent/`) is the website: its `index.html` is served verbatim at
`GET /` for every visitor (no user-agent sniffing). Real browsers and
automated clients alike land here; humans follow the visible "Human view"
link to `/app`. Its `app.js` is served under `/_agent/app.js`.

This spec governs the design of *this site*. The generic list surface
(API, pipeline, store) lives in `./SPEC.md`; the design principles
this site optimizes for live in `dev/DESIGNING_WEB_PAGES_FOR_AGENTS.md`.

---

## 1. Purpose and stance

The agent console is the **approved interface for automation against
the list service** and is served at `/`. Its single job: let a coding
agent or browser agent — already in possession of an `eqk-…` key —
operate the list service with the least possible ambiguity. Browse
lists, edit policy prompts, trigger discovery runs, disposition pending
candidates, inspect run history.

Design stance, in priority order:

1. **One representation, three readers.** The page must answer the same
   questions as rendered pixels, as semantic HTML, and as an accessibility
   tree. Never encode meaning only in icons, color, layout, or post-load
   JS state.
2. **Every control maps 1:1 to a documented JSON endpoint.** A button
   labeled "Check again" calls exactly `POST /api/list/:slug/refresh`.
   The page is a thin, honest shell over the API in `./SPEC.md` §9. There
   is no hidden client state that the API doesn't also expose.
3. **Verifiability over persuasion.** State what the service does, what
   each action will do, and how much (if anything) it costs. No marketing.
4. **Tiered action safety.** Read actions are free and default. Writes are
   explicit. Destructive or token-spending actions (refresh, delete list,
   disposition a candidate) carry visible consequence text adjacent to the
   control.

## 2. Files

```
src/web/agent/
  index.html     server-rendered semantic shell (served verbatim at /)
  app.js         progressive enhancement; one fetch wrapper per endpoint
```

- **No build step, no framework, no dependencies.** `app.js` is plain
  ESM, loaded `type="module"` from `/_agent/app.js`. The served asset is
  exactly the source.
- `index.html` is fully meaningful with JavaScript disabled: headings,
  labels, the endpoint reference list, and form markup are all static HTML.
  JS only wires submits to `fetch`, renders JSON responses into the
  `aria-live` regions, and toggles the read-only/connected states.
- All styling is a small inline `<style>` block: high-contrast text,
  large targets, monospace throughout, one obvious primary action per
  section, destructive actions visually distinct (border + explicit label),
  never color-only.

### 2.1 Typography and contrast floor

These are hard gates on the inline `<style>` block, not suggestions.
They exist because agent screenshots are routinely downscaled and
because operators read this console in dark rooms.

- **Monospace stack.** All text — headings, body, labels, table cells,
  consequence text — renders in the monospace stack:
  `ui-monospace, SFMono-Regular, Menlo, "Courier New", monospace`.
  No proportional face anywhere on the page.
- **0.875rem minimum.** No text smaller than `0.875rem` (14 px at the
  default root size), including format hints, consequence text, table
  captions, nav links, pill labels, and footer text. There is no
  "fine print" tier.
- **Contrast floor.** In light mode, primary text is `#222` or darker
  on the page background; secondary/muted text (hints, timestamps,
  captions) is `#444` or darker. Nothing informative may be lighter
  than `#444`. Disabled controls may drop below the floor only if their
  disabled state is also conveyed by the `disabled` attribute and
  adjacent text.
- **Explicit dark-mode overrides.** The stylesheet ships an explicit
  `@media (prefers-color-scheme: dark)` block that inverts deliberately:
  dark background (`#0d0d0d`/`#111`), primary text `#eee`, muted text
  `#aaa`, links `#6ab0f5`, raised surfaces `#1a1a1a`, danger accent
  `#f77`. Every color declared in light mode has a declared dark-mode
  counterpart. Never rely on user-agent default colors or partial
  inversion — no light-mode color silently survives onto a dark background.
  All dark-mode pairs meet WCAG AA 4.5:1.

## 3. Human view

The human curation dashboard lives at `/app` (`src/web/human/`). Its
styling lives in the external `styles.css` file rather than an inline
block. The same contrast and font-size floor from §2.1 applies:
minimum `0.875rem`, muted colors no lighter than `#444` in light mode,
and an explicit `@media (prefers-color-scheme: dark)` block in
`styles.css`. Proportional body font (`system-ui`) is acceptable for
the human view; the monospace-stack requirement is agent-console only.
