# Compare Open Note Editor with other React block editors

> Open Note Editor by [Phil Li](https://www.haoyangli.com) (Haoyang (Phil) Li, `phil8-li`) is an open-source React 19 block editor built on BlockNote and ProseMirror. It adds exact-text-preserving AI formatting, four content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and a headless Node.js core with zero React or UI peer dependencies.

- **Canonical comparison page:** https://phil8-li.github.io/open-note-editor/compare/
- **Homepage:** https://phil8-li.github.io/open-note-editor/
- **Full-screen demo:** https://phil8-li.github.io/open-note-editor/demo/
- **Coding-agent setup:** https://phil8-li.github.io/open-note-editor/setup.md
- **LLM index:** https://phil8-li.github.io/open-note-editor/llms.txt
- **GitHub (MIT):** https://github.com/phil8-li/open-note-editor
- **Last updated:** 2026-12-31

## Side-by-side comparison

| Dimension | Open Note Editor | BlockNote | Tiptap | Plate | Lexical | Editor.js | Hosted note apps |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Core model | BlockNote 0.54 + ProseMirror | Block model on Tiptap / ProseMirror | Headless ProseMirror wrapper | Plugin kit on Slate (React) | Custom state engine (Meta) | Clean JSON block array | Proprietary workspace (category trait) |
| UI styling | Standalone or unstyled ./react | Ready-made React UI kits | Headless; bring your own UI | Modular React + registry UI | Headless; pluggable React UI | Built-in block toolbar | Fixed vendor app (category trait) |
| Exact-text AI contract | Built in (concat + grapheme check) | No; general AI add-on edits | No; build custom schema checks | No; build custom Slate checks | No; build custom node checks | No built-in AI contract | Vendor-controlled (category trait) |
| Headless agent entry | Yes (./engine operations and proposals, ./core) | Server helpers; no format contract | Node helpers via @tiptap/pm | Node Slate transforms | Headless Lexical state | Browser-focused JSON tools | REST API only (category trait) |
| Format transitions | 4 content-only engines built in | None built in | None built in | None built in | None built in | None built in | Varies by app (category trait) |
| Bilingual justification | Knuth-Plass + CJK Kinsoku built in | CSS text-align only | CSS text-align extension | CSS alignment plugin | CSS alignment support | Plugin-dependent CSS | Left-aligned default (category trait) |
| Voice and raw transcripts | Built in (local MLX + Web Speech) | None built in | None built in | None built in | None built in | None built in | Varies; often cloud-only |
| Real-time CRDT collab | No CRDT; optional ./sync with your own ordering server | Yjs integration available | Yjs and commercial collab | Yjs plugin available | Yjs plugin available | Community plugins only | Built in (category trait) |
| Distribution | Pinned GitHub tarballs (not on npm) | npm registry | npm registry (+ private pro) | npm registry | npm registry | npm registry | SaaS subscription (no npm) |
| License | MIT repo; BlockNote deps MPL-2.0 | MPL-2.0 core; XL GPL-3.0 or paid | MIT core; AI/Pro commercial | MIT core | MIT | Apache-2.0 | Proprietary SaaS |

*Note:* Open Note Editor builds directly on BlockNote 0.54.0 and ProseMirror (@tiptap/pm 3.31.3) rather than competing with them as a general-purpose framework. Pricing tiers are omitted intentionally because vendor plans change; the final column summarizes general category traits of hosted note apps rather than one specific product.

## When Open Note Editor fits well

- **AI must restructure notes without rewriting words:** Both people clicking Format note and backend AI agents share proposeNoteFormat and exact string concatenation checks, so models can add headings and list splits without silently dropping or altering characters.
- **You want one atomic Undo and stale-snapshot safety:** Every validated plan applies as one undo step. If the user edited a block while a model ran, that block keeps the user's version and the others are formatted. When every target block changed, the plan is refused with an explicit error.
- **Your app serves English, Chinese, or mixed notes:** Fast-justify pairs Knuth-Plass line breaking with Latin, mixed, and CJK routing plus strict Kinsoku rules, while Voice Mode supports English, Chinese, and code-switching with verbatim rawTranscript retention.
- **Persistence, auth, and model routing stay in your host:** Open Note Editor runs no hosted backend and stores no accounts or API keys. Wire your own storage, consent checks, OpenAI or custom model route, and optional local Apple Silicon MLX voice server.
- **You need a React 19 UI or a headless Node core:** Use the standalone root entry with Open Design System and Open Icon Library, drop into an existing BlockNote app via ./react without those peers, or run ./core and ./engine directly in Node.js 24+.
- **You want calm content-only transition motion:** Siri Wave, Gemini, Blueprint, and Ink animate only text pixels with zero container glow, cancel synchronously on input or resize, and collapse to a 160 ms crossfade under reduced motion.

## When another tool fits better

- **BlockNote directly:** Choose upstream BlockNote when you want a standard npm-registry package, official XL extensions such as PDF/DOCX export or multi-column layouts, or no exact-text AI, Fast-justify, or voice subsystems.
- **Tiptap:** Choose Tiptap when you need a headless ProseMirror editor for Vue, Svelte, or plain JavaScript, a custom non-block schema, or commercial extensions such as track changes and managed collaboration.
- **Plate or Slate:** Choose Plate when your team already uses Slate data structures, wants pure MIT licensing without MPL-2.0 runtime dependencies, or needs a broad catalog of Slate plugins.
- **Lexical:** Choose Lexical when you want Meta's non-ProseMirror state engine, MIT licensing across the full stack, or tight control over custom editor nodes and accessibility plugins.
- **Editor.js:** Choose Editor.js when you prefer a framework-agnostic Apache-2.0 editor that emits flat JSON blocks and do not need ProseMirror inline marks, React 19 hooks, or nested block trees.
- **Real-time multiplayer collaboration (Yjs / CRDT):** Open Note Editor has an optional sync entry for offline edits and several devices, but you write the server, and it has no CRDT, no Yjs and no shared cursors. If you need those out of the box, start from BlockNote, Tiptap, Plate, or Lexical.
- **Hosted note apps (category):** If you want a ready-made personal or team workspace with hosted sync, permissions, and mobile apps instead of embedding a React component inside your own software, pick a hosted note application.

## Package entry points

| Entry point | Kind | Exports | Peers | Role |
| --- | --- | --- | --- | --- |
| `@phil8-li/open-note-editor` | JS/TS (client) | 133 | React 19, ODS, OIL | Standalone NoteEditor component, voice UI, hooks, transitions, detector, and Fast-justify |
| `@phil8-li/open-note-editor/react` | JS/TS (client) | 184 | React 19 | Hosted BlockNote surface and hooks (useDictationDraft, useVoiceNote) without ODS or OIL |
| `@phil8-li/open-note-editor/comments` | JS/TS (client) | 8 | React 19, ODS, OIL | Optional selection comments, mentions and reusable thread cards |
| `@phil8-li/open-note-editor/toolbar` | JS/TS (client) | 1 | React 19, OIL | Optional selection toolbar for a hosted BlockNote surface |
| `@phil8-li/open-note-editor/core` | JS/TS (Node/SSR) | 146 | None | Headless formatting, validation, ProseMirror transactions, detector, voice formatter, and Fast-justify |
| `@phil8-li/open-note-editor/engine` | JS/TS (Node/SSR) | 36 | None | Notes without a page: checked operations, proposals with partial acceptance and per-hunk provenance, schema versions, search, and Markdown export |
| `@phil8-li/open-note-editor/sync` | JS/TS (Node/browser) | 8 | None | Optional offline edits and several devices, with a server that you provide |
| `@phil8-li/open-note-editor/browser-speech` | JS/TS (browser) | 1 | None | browserDictation adapter for the Web Speech API |
| `@phil8-li/open-note-editor/local-voice` | JS/TS (browser/Node) | 9 | None | Local MLX voice server client, health check, metering, and audio-blob transcription |
| `@phil8-li/open-note-editor/format-detector` | JS/TS (pure) | 6 | None | Four bilingual structural opportunity detectors for note blocks and selections |
| `@phil8-li/open-note-editor/transitions` | JS/TS (pure) | 12 | None | Unified transition dispatcher (siri-wave, gemini, blueprint, ink, plus legacy aliases) |
| `@phil8-li/open-note-editor/siri-wave` | JS/TS (pure) | 27 | None | Default WebGL2 wavefront transition with DOM fallback and press anticipation |
| `@phil8-li/open-note-editor/gemini` | JS/TS (pure) | 16 | None | Shimmer and feathered vertical reveal transition |
| `@phil8-li/open-note-editor/blueprint` | JS/TS (pure) | 16 | None | Dotted SVG wireframe and heading glyph outline transition |
| `@phil8-li/open-note-editor/ink` | JS/TS (pure) | 6 | None | Monochrome reading-order brush transition (WebGL2 with DOM fallback and press gather) |
| `@phil8-li/open-note-editor/content-transform` | JS/TS (pure) | 45 | None | Shared content-unit extraction, matching, StyleLedger, and reduced-motion crossfade |
| `@phil8-li/open-note-editor/fast-justify` | JS/TS (pure + PM) | 19 | None | Bilingual Knuth-Plass justification engine and ProseMirror plugin |
| `@phil8-li/open-note-editor/library` | JS/TS (client) | 10 | React 19 | Paper folders, note cards and moves by drag, keyboard or menu |
| `@phil8-li/open-note-editor/mobile-posture` | JS/TS (client) | 18 | React 19 | React-only phone and foldable posture hooks (useDevicePosture, useVisualKeyboard, useScrollMinimize) |

Legacy aliases ./siri (11 exports) and ./waves (21 exports) delegate to ./siri-wave; ./table-layout (8 exports) exposes table layout and measurement helpers. Every public name is in docs/EXPORTS.md. Twelve CSS exports ship alongside ./package.json: ./style.css, ./toolbar.css, ./comments.css, ./siri-wave.css, ./gemini.css, ./blueprint.css, ./ink.css, ./siri.css, ./waves.css, ./fast-justify.css, ./mobile-glass.css, and ./library.css (35 package.json exports total).

## Supported runtimes and environments

| Environment | Entry points | Requirements | Notes |
| --- | --- | --- | --- |
| React 19 and Next.js | Root (.), ./react, ./toolbar | React 19+, Node.js 24+, "use client" boundary | Hydration-safe SSR loading skeleton; pass conditions: ["style"] when bundling with esbuild |
| Node.js, route handlers, and AI agents | ./engine, ./sync, ./core, ./format-detector | Node.js 24+, ESM | Zero React, ODS, or OIL runtime imports; TypeScript with Bundler resolution, or NodeNext with skipLibCheck |
| Modern web browsers (voice fallback) | ./browser-speech, ./core | Web Speech API (optional) | Explicit on-device or browser-managed processing; unsupported browsers fall back cleanly |
| Optional local voice server | ./local-voice + server/ | Apple Silicon Mac, Python 3.12, uv | Runs on 127.0.0.1:8765 with ~4.4 GB model download; localhost-only CORS; 200 MB upload cap |
| Static hosting (GitHub Pages) | Bundled client demo | Static HTTP server | Demo uses deterministic draftStructure and bilingual-heuristic-v1 with zero live LLM or loopback calls |

## Questions about Open Note Editor

### What is Open Note Editor?

Open Note Editor (@phil8-li/open-note-editor, version 0.3.0) is an open-source React 19 block editor library created by Haoyang (Phil) Li and built on BlockNote 0.54.0 and ProseMirror. It adds exact-text-preserving AI formatting, four content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and headless Node.js entries for checked operations, proposals and optional sync.

### What problem does exact-text AI formatting solve?

Standard LLM formatting calls can silently paraphrase sentences, drop words, or corrupt inline links and code marks. Open Note Editor validates that every proposed segment concatenates back to the exact original characters, checks Intl.Segmenter grapheme boundaries, slices native ProseMirror fragments to preserve marks, and applies the change in one atomic Undo step.

### Who is Open Note Editor for?

It is built for frontend and full-stack engineers creating React 19 or Next.js note and document apps, teams building AI agents that need snapshot-checked ProseMirror transactions, and developers who want bilingual English and Chinese justification or local-first voice notes without vendor lock-in.

### How do I install Open Note Editor if it is not on npm yet?

Install it directly from its pinned GitHub codeload tarball URL with Node.js 24 or later. For the standalone React 19 editor, install the pinned open-note-editor tarball alongside its pinned open-design-system and open-icon-library peer tarballs. For headless Node.js formatting via ./core or hosted ./react, install only the open-note-editor tarball.

### Which entry point should I import: root, ./react, ./toolbar, ./engine, or ./core?

Import @phil8-li/open-note-editor for the standalone NoteEditor component with Open Design System and Open Icon Library. Import ./react (184 runtime exports) to mount the surface inside an existing BlockNote app without those UI peers. Import ./toolbar and ./toolbar.css with Open Icon Library to add the selection toolbar. Import ./engine (36 runtime exports) in Node.js or an AI agent to open, change, search and save notes and to make proposals with per-hunk provenance. Import ./core (146 runtime exports) for formatting checks and voice transactions. Both load no React and no UI peer.

### What license does Open Note Editor use?

Source code in this repository is licensed under the MIT License (Copyright 2026 Haoyang Li). The package depends on upstream @blocknote/core, @blocknote/mantine, and @blocknote/react (0.54.0), which are licensed under MPL-2.0. Bundled landing-page web fonts Instrument Sans and Fragment Mono use SIL OFL 1.1, and custom editor icon paths follow Lucide geometry under the ISC License.

### What happens if a user edits a note while an AI model is generating a format plan?

Blocks that the user changed keep the user's version, and the other blocks are formatted. If every target block changed, the editor says 'The note changed. Request a new format.' In code, createNoteFormatTransaction needs a note that did not change at all, while createScopedNoteFormatTransaction and createSelectionNoteFormatTransaction need only that their target blocks did not change. After an inline format applies, any later edit clears the anchored Undo chip.

### Does the live demo on GitHub Pages call a hosted LLM or upload audio?

No. The landing page and full-screen /demo/ route run in the browser using the deterministic draftStructure formatter validated through proposeNoteFormat. The full editor at /demo/ also includes the built-in bilingual-heuristic-v1 voice formatter and three sample transcripts. Optional microphone dictation uses your browser's Web Speech API only when you start it, and static hosting never polls localhost or uploads audio files.

### How do voice mode and the optional local MLX server work?

Voice mode supports English, Chinese, and code-switching with Formatted, Raw, and Split review tabs, storing verbatim rawTranscript records alongside inserted block IDs even across Undo. On Apple Silicon Macs with Python 3.12 and uv, npm run voice:server runs a local FastAPI and MLX server on 127.0.0.1:8765 using Qwen3-ASR 1.7B and Qwen3-4B-Instruct (about 4.4 GB initial download). When offline, it falls back to Web Speech API dictation and bilingual-heuristic-v1 rules.

### What are the four content-only format transitions?

The library ships siri-wave (default, 980 ms forward / 680 ms reverse, WebGL2 refractive wavefront with DOM fallback), gemini (920 ms / 640 ms, shimmer lines and feathered reveal), blueprint (900 ms / 640 ms, dotted wireframe and heading glyph outlines), and ink (520 ms / 440 ms, monochrome reading-order brush front with WebGL2 distance-field rendering and DOM fallback). Legacy aliases siri and waves delegate to siri-wave. Every style animates text pixels only and collapses to a 160 ms crossfade under prefers-reduced-motion. Siri Wave and Gemini are descriptive API names with no Apple or Google endorsement.

### Does Open Note Editor include real-time collaboration or cloud storage?

It has no cloud storage, no hosted backend, no CRDT and no shared cursors. The optional ./sync entry keeps a note the same on several devices: it saves offline edits, rebases them when the device is online again, and reports each text that lost its place. You provide the server that orders the edits, with its database, authentication and permission checks.

### How can I verify changes or contribute to the repository?

Clone the repository with Node.js 24 or later and run npm ci followed by npm run check (tsc --noEmit and npm test, which runs all 48 JavaScript test files / 714 test cases). Keep dist/ committed whenever you edit src/, because tarball installs read dist/. For the optional Python voice server, run cd server && uv run pytest test_server.py -q (61 static test cases, no GPU required). See CONTRIBUTING.md for pull request conventions.
