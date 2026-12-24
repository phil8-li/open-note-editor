---
name: "Open Note Editor Landing Page"
version: "0.2.0"
theme: light
hero_archetype: "H1"
footer_archetype: "F10"
closing_device: "Trimmed 6-link slash-separated inline editorial nav paired with a single typesetter colophon block and bottom-hairline Back to top link"
tokens:
  colors:
    bg: "#FCFBF8"
    surface: "#F4F1EA"
    surface-2: "#FFFFFF"
    text: "#16181D"
    text-2: "#4B5160"
    text-3: "#5C6270"
    accent: "#2554C7"
    accent-text: "#1E44A8"
    accent-fill: "#1D4ED8"
    accent-on: "#FFFFFF"
    add: "#15803D"
    add-text: "#146C34"
    add-bg: "#ECFDF3"
    add-line: "#86EFAC"
    danger: "#B91C1C"
    danger-bg: "#FEF2F2"
    danger-line: "#FCA5A5"
    danger-text: "#991B1B"
    line: "rgb(22 24 29 / 0.11)"
    line-strong: "rgb(22 24 29 / 0.19)"
    pill: "#E8EEF9"
    pill-hover: "#DCE5F6"
    btn-ink: "#FCFBF8"
    btn-fill-hover: "#242830"
    nav-frost: "rgb(252 251 248 / 0.86)"
    tint-subtle: "rgb(22 24 29 / 0.03)"
    tint-hover: "rgb(22 24 29 / 0.06)"
    sheet-shadow: "0 24px 64px -20px rgb(22 24 29 / 0.14), 0 4px 16px -4px rgb(22 24 29 / 0.06)"
  typography:
    font: "\"Inter\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", system-ui, sans-serif"
    display: "\"Instrument Sans\", var(--font)"
    mono: "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Consolas, monospace"
  spacing:
    wrap: "1120px"
    wrap-stage: "960px"
    gutter: "clamp(16px, 4vw, 40px)"
    section: "clamp(68px, 8.5vw, 118px)"
    head-gap: "clamp(28px, 3.6vw, 44px)"
    tabs-gap: "clamp(18px, 2vw, 26px)"
  rounded:
    radius-control: "10px"
    radius-shot: "14px"
    radius-frame: "18px"
    radius-tab-rail: "12px"
    radius-tab: "9px"
  motion:
    frost: "blur(16px) saturate(1.4)"
    ease-out: "cubic-bezier(0.23, 1, 0.32, 1)"
    ease-hover: "cubic-bezier(0.4, 0, 0.2, 1)"
---

# Design System — Open Note Editor Site

Warm alabaster parchment (`#FCFBF8` desk ground, `#F4F1EA` toolbar surface, `#FFFFFF` sheet surface, `#16181D` graphite ink, and `#2554C7` cobalt accent) paired with self-hosted Instrument Sans display headings, Inter Variable prose, and a single unified peeking `NoteEditor` sheet frames Open Note Editor as a focused writing desk.

## Architecture

- **Hero (`H1`) + Unified Peeking Stage:** Centered editorial stack capped at 4 stacked layers above the `#playground` visual anchor (`header.nav`, `h1`, `hero-sub`, `hero-actions`). The peeking sheet and `#playground` are one continuous surface: SSR-painted HTML displays the exact default `Editorial essay` note and controls on first paint, then `site/app.js` hydrates it with code-split `site/playground.tsx` and `site/playground.css` after first paint.
- **Footer (`F10`):** Asymmetric 60/40 alabaster colophon separated by a 1px top hairline. Left holds a 6-link slash-separated inline nav; right holds the single typesetter colophon block, public sibling links, and Markdown mirror links; bottom hairline pairs expandable `Licenses & notices` with `Back to top`. Zero ambient WebGL shaders, floating inspectors, or footer theme switchers.
- **Single token owner:** `site/styles.css` owns all marketing-shell tokens inside `TOKENS:START` / `TOKENS:END`. `scripts/check-site.mjs --only static` checks 1:1 parity with the YAML frontmatter above.
- **CSS cascade isolation:** `site/playground.css` is inserted **before** `#site-styles` so the landing page's unlayered tokens (`--accent`, `--bg`, `--text`) always win on `:root`, while `.pg-host` and portal overlays restore Open Design System's monochrome `--accent: var(--sem-background-secondary-weakest)`.
- **Subpath-safe `/demo/` route:** `site/demo/` reuses `site/demo-shared.ts` for the full-screen editor route using strictly relative paths so GitHub Pages subpath hosting (`/open-note-editor/`) resolves with zero 404s.

## Do's and Don'ts

- **Single token owner.** Rule: keep all hex color literals inside the `TOKENS:START` / `TOKENS:END` block in `site/styles.css` and mirror `:root` 1:1 in `DESIGN.md`. Why: prevents token drift and broken contrast pairs. Scope: `site/styles.css`, `site/playground.css`, `DESIGN.md`. Escape: inline SVG data URIs for sample-note content in `site/demo-shared.ts` and `site/favicon.svg`.
- **Safe viewport units.** Rule: use `100%` for full width and `svh`/`dvh` for viewport-relative vertical lengths; never write `100vw` or bare `vh`. Why: prevents scrollbar horizontal overflow and mobile browser URL-bar clipping. Scope: `site/*.css`. Escape: none.
- **Zero ambient page shaders.** Rule: do not add decorative WebGL hero or footer shaders to the landing page. Why: keeps the writing desk calm, eliminates GPU overhead on idle load, and preserves sibling-family uniqueness. Scope: `site/`. Escape: transient WebGL2 canvas created inside the live `NoteEditor` during a `siri-wave` transition.
- **Static-host honesty.** Rule: never poll `http://127.0.0.1:8765/health` automatically on the landing page or `/demo/`, and label client-side formatting (`draftStructure` + `proposeNoteFormat`) and browser Web Speech processing explicitly. Why: avoids mixed-content and Private Network Access errors on HTTPS GitHub Pages and sets accurate expectations for visitors. Scope: `site/demo-shared.ts`, `site/playground.tsx`, `site/demo/demo-app.tsx`, `site/index.html`. Escape: `examples/demo.tsx` used locally with `npm run demo:voice`.
- **Fail-open reveals and reduced motion.** Rule: render hero copy and the peeking sheet visible immediately on first paint, gate below-the-fold reveals behind `html.js-ready` and `@media (prefers-reduced-motion: no-preference)` with a fail-open timer, and render `0` running animations under `prefers-reduced-motion: reduce`. Why: keeps content readable if scripts stall and respects vestibular preferences. Scope: `site/styles.css`, `site/app.js`. Escape: none.
- **Subpath-safe relative URLs.** Rule: use `./` and `../` for all local links, scripts, stylesheets, and fonts. Why: GitHub Pages serves this repository at `/open-note-editor/`. Scope: `site/**/*.html`, `site/**/*.js`, `site/**/*.css`. Escape: canonical, Open Graph, and sitemap absolute `https://phil8-li.github.io/open-note-editor/...` URLs.
- **Geometric text rendering.** Rule: set `text-rendering: geometricPrecision` on the landing `body` and `text-rendering: inherit` on `button, input, select, textarea`. Why: Linux Chromium hints Inter Variable advances to whole pixels, producing uneven glyph spacing. Scope: `site/styles.css` landing shell. Escape: `.pg-host` (the embedded live NoteEditor) resets to `auto` to keep authentic editor rendering.

## Settled trade-offs

- **Install commands match `README.md`.** Both `#start` install commands and the hero tarball CTA match the pinned SHA documented in `README.md` (`scripts/set-install-pin.mjs` sets all of them) together with the pinned Open Design System and Open Icon Library archives enforced by `test/package-entrypoints.test.mjs`.
- **Toggling `html.dark` for editor Paper/Dark tone.** The landing page shell defaults to and stays warm alabaster parchment because it reads `--bg` / `--text` tokens exclusively. The live editor defaults to `Paper` (light) and toggles `.dark` on `<html>` only when a visitor switches the sheet rail to `Dark`, flipping Open Design System and BlockNote tokens across `.pg-host` and body-mounted portals together.
