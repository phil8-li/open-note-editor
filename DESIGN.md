---
name: "Open Note Editor Landing Page"
version: "0.3.0"
theme: light
hero_archetype: "Single sheet under a reading lamp"
footer_archetype: "Macro crop of a marked proof"
closing_device: "One blue pencil rule under the original words leads to the editor."
tokens:
  colors:
    light: "#ffe2b2"
    vellum: "#fff9ea"
    fold: "#cbb696"
    pen: "#264f98"
    strike: "#9a382e"
    print: "#221d19"
    paper: "#ffffff"
    paper-soft: "#f5f5f5"
    ink: "#0e1a20"
    ink-2: "rgba(14, 26, 32, 0.72)"
    ink-3: "rgba(14, 26, 32, 0.66)"
    rule: "rgba(14, 26, 32, 0.08)"
    rule-strong: "rgba(14, 26, 32, 0.14)"
    stage: "#080808"
    stage-raised: "#161616"
    on-stage: "#fafafa"
    on-stage-2: "rgba(255, 255, 255, 0.76)"
    on-stage-3: "rgba(255, 255, 255, 0.6)"
    stage-rule: "rgba(255, 255, 255, 0.1)"
    stage-rule-strong: "rgba(255, 255, 255, 0.24)"
    focus: "#1d4ed8"
    focus-on-stage: "#fafafa"
  typography:
    font-sheet: "Georgia, \"Times New Roman\", serif"
    font-sans: "\"Instrument Sans\", ui-sans-serif, system-ui, sans-serif"
    font-mono: "\"Fragment Mono\", ui-monospace, monospace"
    text-hero: "clamp(2.5rem, 5.6vw, 5.25rem)"
    text-close: "clamp(2.75rem, 8vw, 8rem)"
    text-section: "clamp(2rem, 4.5vw, 3.75rem)"
    text-value: "clamp(1.75rem, 3.2vw, 2.75rem)"
    text-lead: "1.125rem"
    text-body: "1rem"
    text-meta: "0.875rem"
  spacing:
    w-thought: "800px"
    w-rows: "980px"
    w-proof: "1040px"
    w-wide: "1200px"
    gutter: "clamp(20px, 5vw, 64px)"
    chapter: "clamp(80px, 10vw, 144px)"
    thought-gap: "clamp(32px, 4vw, 56px)"
    nav-h: "max(56px, 3.5rem)"
  rounded:
    radius-control: "10px"
    radius-code: "12px"
    radius-stage: "clamp(14px, 1.8vw, 24px)"
  motion:
    ease-out: "cubic-bezier(0.16, 1, 0.3, 1)"
    ease-in-out: "cubic-bezier(0.65, 0, 0.35, 1)"
  texture:
    grain-paper: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
    grain-stage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
---

# Open Note Editor landing page

One sample follows the reader from a rough note through a formatting check to the full editor. Instrument Sans sets the centered promises and labels, and Fragment Mono sets the code. Both fonts are served locally under the SIL Open Font License. The sample itself uses a system serif to distinguish the printed words from the interface.

## A sheet in desk light

The obsidian ground stays still while a single warm sheet and the promise recede under the page. A folded corner catches the light. The blue rule marks a phrase to watch, not a verdict. **Format sample** runs the same local drafting rules as the editor through the headless validator. The lines keep their original spaces, and the result and Undo appear in the margin only after the check.

## Reading order

1. White paper covers the opening. The story wipes between three prepared states with the first line fixed. The rejected word sits above the original, not in it. When the whole story cannot fit, it stacks. Reduced motion, print and script-free reading also show the states in order.
2. The unpinned demo on soft gray starts with an editable example. The source and result share one white surface. A deliberate change tests the real validator. Scrolling never changes the draft or selection.
3. Two equal routes on white separate React setup from a Node.js script. Commands and snippets match the README, with a working copy control on each. The code stays left aligned.
4. Four ruled facts on soft gray separate the editor’s capabilities from the host’s responsibilities. The entry point table is available on request; longer comparisons and the FAQ live on the comparison page.

## Last frame

The page lifts off a close view of the sample, not a visitor’s draft. The blue rule returns at the scale of the screen. Only the light moves. The paper fades to obsidian behind the closing line and the link to the separate full editor.

## Implementation checks

- Keep raw colors inside `TOKENS:START` and `TOKENS:END` and mirror the root tokens in the frontmatter. Use container units for the objects and small viewport units for the two scenes.
- Keep the hero bundle below 60 KiB and free of React, BlockNote and ProseMirror. The separate demo bundle is never requested by the landing page.
- Use relative URLs for GitHub Pages subpaths. Update the comparison layout in its generator and regenerate the Markdown mirrors and JSON-LD together.
- Keep the site free of automatic microphone requests, local service probes and note text in tracking events.
