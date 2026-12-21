---
name: Open Note Editor Landing Page
version: "0.2.0"
tokens:
  colors:
    bg: "#000000"
    surface: "#0a0a0a"
    surface-2: "#141414"
    text: "#fafafa"
    text-2: "#a1a1aa"
    text-3: "#8a8a93"
    accent: "#60a5fa"
    accent-text: "#8ab4f8"
    accent-fill: "#1d4ed8"
    accent-on: "#ffffff"
    accent-glow: "rgb(96 165 250 / 0.18)"
    add: "#7ee2a8"
    danger-bg: "#2a1215"
    danger-line: "#7f1d1d"
    danger-text: "#fca5a5"
    line: "rgb(255 255 255 / 0.09)"
    line-strong: "rgb(255 255 255 / 0.16)"
    pill: "#102042"
    pill-hover: "#162b57"
    btn-ink: "#0b0b0b"
    btn-fill-hover: "#ffffff"
    nav-frost: "rgb(0 0 0 / 0.78)"
    tweak-frost: "rgb(14 14 16 / 0.88)"
    paper-bg: "#ffffff"
    paper-text: "#0c1014"
    paper-muted: "#525866"
    paper-line: "rgb(12 16 20 / 0.12)"
    handle-bg: "#ffffff"
    swatch-blue: "#60a5fa"
    swatch-cobalt: "#7da2e8"
    swatch-emerald: "#34d399"
    swatch-amber: "#fbbf24"
  typography:
    font: "\"Inter\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", system-ui, sans-serif"
    display: "\"Instrument Sans\", var(--font)"
    mono: "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Consolas, monospace"
  spacing:
    wrap: "1120px"
    wrap-wide: "1240px"
    gutter: "clamp(16px, 4vw, 40px)"
    section: "clamp(72px, 9vw, 128px)"
    head-gap: "clamp(28px, 3.6vw, 44px)"
    tabs-gap: "clamp(18px, 2vw, 26px)"
    frame-inset: "6px"
  rounded:
    radius-control: "10px"
    radius-shot: "14px"
    radius-frame: "20px"
    radius-tab-rail: "12px"
    radius-tab: "9px"
    radius-track: "8px"
    radius-thumb: "4px"
  motion:
    frost: "blur(18px) saturate(1.6)"
    ease-out: "cubic-bezier(0.23, 1, 0.32, 1)"
    ease-in-out: "cubic-bezier(0.77, 0, 0.175, 1)"
    ease-hover: "cubic-bezier(0.4, 0, 0.2, 1)"
---

# Design System — Open Note Editor Site

Pure dark studio ink (`#000000` canvas, `#0a0a0a` and `#141414` elevated surfaces, calm signal blue `#60a5fa` accent) paired with self-hosted Instrument Sans display headings, Inter prose, and an in-page Dark/Paper toggle on the live editor sheet frames Open Note Editor like a typesetter's light table, with the real BlockNote-powered editor as the centerpiece.

## Architecture

- `site/styles.css` is the single token owner for the marketing shell (`:root` and `[data-accent]`). `scripts/check-site.mjs --only static` checks 1:1 parity with the YAML frontmatter above.
- `site/app.js` stays free of React, BlockNote, and ProseMirror. It mounts the original MIT WebGL1 shaders (`site/family-shader.js` + `site/shader.js`) and lazily imports `playground.js` and `playground.css` when `#playground` nears the viewport or is triggered.
- `site/playground.css` is inserted **before** `#site-styles` so the landing page's unlayered tokens (`--accent`, `--bg`, `--text`) always win on `:root`, while `.pg-host` and portal overlays restore Open Design System's monochrome `--accent: var(--sem-background-secondary-weakest)`.
- `site/demo/` reuses `site/demo-shared.ts` for the full-screen editor route using strictly relative paths so GitHub Pages subpath hosting (`/open-note-editor/`) resolves with zero 404s.

## Do's and Don'ts

- **Single token owner.** Rule: keep all hex color literals inside the `TOKENS:START` / `TOKENS:END` block in `site/styles.css` and mirror `:root` 1:1 in `DESIGN.md`. Why: prevents token drift and broken contrast pairs across the four accent presets. Scope: `site/styles.css`, `site/playground.css`, `DESIGN.md`. Escape: inline SVG data URIs for sample-note content in `site/demo-shared.ts` and `site/favicon.svg`.
- **Safe viewport units.** Rule: use `100%` for full width and `100svh` for hero/footer heights; never write `100vw` or bare `vh`. Why: prevents scrollbar horizontal overflow and mobile browser URL-bar clipping. Scope: `site/*.css`. Escape: `100dvh` for fixed full-screen drawers or modals if added later.
- **Shader placement and fallback.** Rule: place ambient WebGL shaders in the hero and footer bands only, cap peak WebGL contexts at `<= 4` (2 mounted by default), defer footer shader creation, and pair every shader host with a 9-stop smoothstep CSS mask and a CSS gradient fallback. Why: keeps middle reading bands clear and supports reduced-motion and non-WebGL browsers cleanly. Scope: `site/shader.js`, `site/family-shader.js`, `site/styles.css`. Escape: transient WebGL2 canvas created inside the live `NoteEditor` during a `siri-wave` transition.
- **Static-host honesty.** Rule: never poll `http://127.0.0.1:8765/health` automatically on the landing page or `/demo/`, and label client-side formatting (`draftStructure` + `proposeNoteFormat`) and browser Web Speech processing explicitly. Why: avoids mixed-content and Private Network Access errors on HTTPS GitHub Pages and sets accurate expectations for visitors. Scope: `site/demo-shared.ts`, `site/playground.tsx`, `site/demo/demo-app.tsx`, `site/index.html`. Escape: `examples/demo.tsx` used locally with `npm run demo:voice`.
- **Fail-open reveals and reduced motion.** Rule: gate pre-entrance hiding behind `html.js-ready` and `@media (prefers-reduced-motion: no-preference)` with a fail-open timer, and render `0` running animations under `prefers-reduced-motion: reduce`. Why: keeps content readable if scripts stall and respects user vestibular preferences. Scope: `site/styles.css`, `site/app.js`. Escape: none.
- **Subpath-safe relative URLs.** Rule: use `./` and `../` for all local links, scripts, stylesheets, and fonts. Why: GitHub Pages serves this repository at `/open-note-editor/`. Scope: `site/**/*.html`, `site/**/*.js`, `site/**/*.css`. Escape: canonical, Open Graph, and sitemap absolute `https://phil8-li.github.io/open-note-editor/...` URLs.
- **Geometric text rendering.** Rule: set `text-rendering: geometricPrecision` on the landing `body` and `text-rendering: inherit` on `button, input, select, textarea`. Why: Linux Chromium hints Inter Variable advances to whole pixels, producing uneven glyph spacing. Scope: `site/styles.css` landing shell. Escape: `.pg-host` (the embedded live NoteEditor) resets to `auto` to keep authentic editor rendering.

## Settled trade-offs

- **Install commands match `README.md`.** Both `#start` install commands match the pinned SHA documented in `README.md` (`72d1df54...`, pushed `main` HEAD for v0.2.0) together with the pinned Open Design System and Open Icon Library archives enforced by `test/package-entrypoints.test.mjs`.
- **Toggling `html.dark` for editor Paper/Dark tone.** The landing page shell stays pure dark regardless of the editor's sheet tone because it reads `--bg` / `--text` tokens exclusively. Toggling the `.dark` class on `<html>` flips Open Design System and BlockNote tokens together across both `.pg-host` and portaled menus/tooltips appended to `document.body`.
