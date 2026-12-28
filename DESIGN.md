---
name: "Open Note Editor Landing Page"
version: "0.3.0"
theme: light
hero_archetype: "H1"
footer_archetype: "F10"
closing_device: "Low-angle view of the verified note beside a link to the full editor"
tokens:
  colors:
    light: "#2a84ff"
    light-2: "#9a68ff"
    light-at: "30% 62%"
    light-2-at: "70% 58%"
    sheet-dark: "#0b0f1c"
    sheet-mid: "#182039"
    sheet-edge: "#95baff"
    mark: "#d5e7ff"
    mark-dark: "#1d5198"
    mark-ink: "#103d75"
    verified: "#85edbd"
    fault: "#ffad9e"
    shadow: "rgba(0, 0, 0, 0.55)"
    paper: "#ffffff"
    paper-raised: "#f5f5f5"
    ink: "#0e1a20"
    ink-2: "rgba(14, 26, 32, 0.72)"
    ink-3: "rgba(14, 26, 32, 0.62)"
    rule: "rgba(12, 16, 20, 0.08)"
    rule-strong: "rgba(14, 26, 32, 0.14)"
    stage: "#050505"
    stage-section: "#080808"
    stage-raised: "#121212"
    on-stage: "#fafafa"
    on-stage-2: "rgba(255, 255, 255, 0.82)"
    on-stage-3: "rgba(255, 255, 255, 0.6)"
    stage-rule: "rgba(255, 255, 255, 0.1)"
    stage-rule-strong: "rgba(255, 255, 255, 0.2)"
    focus: "#1d4ed8"
    focus-on-stage: "#fafafa"
  typography:
    font-sans: "\"Instrument Sans\", ui-sans-serif, system-ui, sans-serif"
    font-mono: "\"Fragment Mono\", ui-monospace, monospace"
    text-poster: "clamp(2.75rem, 5.5vw, 4.5rem)"
    text-section: "clamp(2rem, 4.5vw, 3.75rem)"
    text-value: "clamp(1.0625rem, 1.5vw, 1.375rem)"
    text-lead: "1.125rem"
    text-body: "1rem"
    text-meta: "0.875rem"
  spacing:
    wrap: "1184px"
    gutter: "clamp(20px, 5vw, 64px)"
    section: "clamp(72px, 10vw, 152px)"
    nav-h: "56px"
  rounded:
    radius-control: "10px"
    radius-code: "12px"
    radius-frame: "clamp(16px, 3vw, 32px)"
    radius-frame-super: "clamp(40px, 9vw, 128px)"
  motion:
    ease-out: "cubic-bezier(0.16, 1, 0.3, 1)"
    ease-in-out: "cubic-bezier(0.65, 0, 0.35, 1)"
  texture:
    grain-paper: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
    grain-stage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
---

# Open Note Editor landing page

The opening and closing scenes sit on obsidian. In between, white paper and an ink accent keep the examples, code and limitations readable. The only dark surface on the paper is the live comparison. Instrument Sans sets both the poster and the note. Fragment Mono sets code and status text. Both are served locally under the SIL Open Font License.

## The two sheets

The dark original sits behind a brighter, formatted version of the same note. Blue and violet light separate their edges. The paired highlights let a reader trace a sentence with the pointer or keyboard. The first view is the finished result, including when scripts are unavailable. On phones, only the corner of the original shows, leaving room for the result and its check.

**Show original** removes the heading and list styles. **Format note** uses the same deterministic drafting rules as the full editor and submits them to the headless proposal validator. The check requires an exact comparison including spaces and punctuation. Only the lines move when formatting. Reduced motion removes the movement, tilt and scroll pinning.

## Paper

1. The demo shows a source and one result. A deliberate substitution demonstrates rejection. A visitor's draft stays in the browser and never becomes the sample in the hero or footer.
2. The guide mirrors the pinned commands and React component in the README. The third step is the alternative installation for headless use.
3. Two columns separate supported work from host responsibilities. The entry point table expands on request; longer comparisons and the FAQ live on the comparison page.
4. A single ruled strip holds the release, test counts and contribution links.

## Last frame

The dark original is gone. A low view of the same finished sheet brings its final lines and verification mark close to the reader. The action opens the full editor at `./demo/`, which retains its own styles, controls, voice samples and transitions.

## Implementation checks

- Keep raw colors inside `TOKENS:START` and `TOKENS:END` and mirror the root tokens in the frontmatter. Use container units for the objects and small viewport units for the two scenes.
- Keep the hero bundle below 60 KiB and free of React, BlockNote and ProseMirror. The separate demo bundle is never requested by the landing page.
- Use relative URLs for GitHub Pages subpaths. Update the comparison layout in its generator and regenerate the Markdown mirrors and JSON-LD together.
- Keep the site free of automatic microphone requests, local service probes and note text in tracking events.
