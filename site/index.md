# Open Note Editor

> Open-source React 19 block editor on BlockNote and ProseMirror, with AI formatting that keeps every word, a headless document engine with reviewable proposals, optional offline sync, and bilingual voice notes.

Open Note Editor (`@phil8-li/open-note-editor`, v0.3.0) by [Phil Li](https://www.haoyangli.com) (Haoyang (Phil) Li, `phil8-li`) is an open-source (MIT) React 19 block editor built on BlockNote 0.54.0 and ProseMirror (`@tiptap/pm` 3.31.3). Persistence, model routing, and speech capture stay behind host interfaces.

- **Canonical website:** https://phil8-li.github.io/open-note-editor/
- **Full-screen interactive demo:** https://phil8-li.github.io/open-note-editor/demo/
- **Compare editors and FAQ:** [https://phil8-li.github.io/open-note-editor/compare/](https://phil8-li.github.io/open-note-editor/compare/) ([Markdown](https://phil8-li.github.io/open-note-editor/compare/index.md))
- **Coding-agent setup guide:** [https://phil8-li.github.io/open-note-editor/setup.md](https://phil8-li.github.io/open-note-editor/setup.md)
- **LLM index:** [https://phil8-li.github.io/open-note-editor/llms.txt](https://phil8-li.github.io/open-note-editor/llms.txt)
- **Source repository (MIT):** https://github.com/phil8-li/open-note-editor
- **Last updated:** 2026-12-31

## Live browser playground and demo

**Format sample** turns three reminders into a list and checks every character. Undo restores the paragraph. [See the check in action](https://phil8-li.github.io/open-note-editor/#story).

Your app supplies accounts, storage, permissions and any sync server or model calls.

[Try it with your own words](https://phil8-li.github.io/open-note-editor/#demo) starts with an editable note. The sample uses the local formatter without a model. Other examples show meeting notes, English and Chinese, and a rejected change.

The full-screen editor at [https://phil8-li.github.io/open-note-editor/demo/](https://phil8-li.github.io/open-note-editor/demo/) runs in the browser with 4 sample notes (Editorial essay, Product review, EN + 中文 sync, Voice mode sync) and 3 bilingual voice transcript samples (EN + 中文 mixed, English product review, 中文项目复盘) in Stream or Instant playback.

- **Format note** executes the deterministic `draftStructure` rule engine validated through the real `proposeNoteFormat` contract (no live LLM API call).
- **Voice mode** uses the built-in `bilingual-heuristic-v1` formatter and optional browser Web Speech API dictation when invoked. Static hosting never polls `127.0.0.1:8765` or uploads audio files; run `npm run voice:server` locally on Apple Silicon for Qwen3-ASR and Qwen3-4B.

## Four subsystems sharing one contract

### Exact-text formatting contract

Extracts eligible prose (paragraphs, non-toggleable headings, bullet and numbered list items) while preserving inline atoms as U+FFFC and leaving tables, code blocks, quotes, checklists, toggles, media, dividers, and nested groups untouched.

- Checks exact string concatenation and Intl.Segmenter grapheme-cluster boundaries before slicing native ProseMirror fragments with body.content.cut so links, colors, and inline marks stay intact.
- Limits per request: 300 source blocks, 60,000 total characters, 200-character block IDs, 200,000-character model JSON responses, and 600 output segments.
- Restricts headings to H2 and H3 (H3 cannot precede the first H2) and caps optional headingBefore labels at 100 characters.
- Applies whole-note, single-block, or selection plans in one atomic closeHistory transaction. An edit in another block does not refuse a plan for a block or a selection; when each target block changed, it throws "The note changed. Request a new format."
- Defaults to inline review mode with a snapshot-guarded Formatted Undo chip that clears after subsequent edits; supports opt-in dialog review via formatReviewMode="dialog".
- Includes 4 bilingual opportunity detectors (ordinal-steps, parallel-list, dense-paragraph, section-heading) that surface one floating suggestion pill at a time.

### Four content-only format transitions

Pure DOM and TypeScript engines with zero runtime dependencies, SSR-safe at import time, tracking every DOM mutation in a StyleLedger for synchronous cancellation on pointer press, typing, composition, outside edits, or resize.

- siri-wave (default): 980 ms forward, 680 ms reverse, WebGL2 refractive wavefront with DOM per-line fallback and press-and-hold anticipation.
- gemini: 920 ms forward, 640 ms reverse, shimmer lines and feathered vertical reveal.
- blueprint: 900 ms forward, 640 ms reverse, dotted SVG wireframe, glyph outlines for headings, and vertical glide.
- ink: 520 ms forward, 440 ms reverse, monochrome brush front following reading order with WebGL2 distance-field rendering, DOM fallback, and press-and-hold gather.
- Legacy aliases siri and waves delegate to siri-wave. All styles collapse to a 160 ms opacity crossfade under prefers-reduced-motion.
- Preset names Siri Wave and Gemini are descriptive API identifiers only and do not imply endorsement by Apple Inc. or Google LLC.

### Bilingual Fast-justify typography

ProseMirror-safe inline-flow justification engine exported at @phil8-li/open-note-editor/fast-justify.

- Three modes: left, fast-justify (default), and native-justify.
- Three script tiers based on CJK ratio: latin (< 0.15), mixed (0.15 to 0.70), and cjk (> 0.70).
- Uses Knuth-Plass dynamic line breaking, optical hanging punctuation and opening quotes, strict CJK Kinsoku rules, and a subset of TeX US-English Liang hyphenation patterns (off by default in live editing).
- Falls back automatically to left alignment when the column width drops below 34em, preserving caret position, selection, IME composition, and Undo.

### Bilingual voice notes and optional local server

Supports plain dictation (dictation prop) and full Voice Mode (voice prop) for English, Chinese, and code-switching.

- Three language modes (Auto EN + 中文, English, 中文) and three review tabs (Formatted, Raw, Split with numbered source-span matches).
- Saves verbatim rawTranscript inside VoiceNoteRecord alongside inserted block IDs so the Formatted / Raw transcript view switch can copy raw text, revert to raw, restore formatted, or reopen in voice even after Undo.
- Ships browserDictation (Web Speech API, explicit on-device or browser-managed processing) and the in-browser bilingual-heuristic-v1 formatter for offline or static-host fallback.
- Ships an optional Python 3.12 FastAPI and MLX server in server/ for Apple Silicon (127.0.0.1:8765, about 4.4 GB initial model download, 200 MB max upload, localhost-only CORS) using mlx-community/Qwen3-ASR-1.7B-8bit and mlx-community/Qwen3-4B-Instruct-2507-4bit.

## Verified package numbers

| Metric | Value |
| --- | --- |
| Package version | `0.3.0` (Node `>=24`, React `^19.0.0`, ESM) |
| Runtime dependencies | 4 (`@blocknote/core`, `@blocknote/mantine`, `@blocknote/react` 0.54.0, `@tiptap/pm` 3.31.3; zero Yjs/CRDT deps) |
| Block types | 16 featured (10 convertible via Turn into) + 7 extra slash-menu entries + 1 AI action |
| Package exports | 35 total (22 JS/TS, 12 CSS, 1 `./package.json`) |
| Runtime exports (main entries) | 133 in root `.`, 184 in `./react`, 146 in `./core` |
| Format transitions | 4 canonical (`siri-wave`, `gemini`, `blueprint`, `ink`) + 2 aliases (`siri`, `waves`); 160 ms reduced motion |
| Format opportunity detectors | 4 (`ordinal-steps`, `parallel-list`, `dense-paragraph`, `section-heading`) |
| Formatting request limits | 300 blocks, 60,000 chars, 600 output segments, 200,000-char response |
| JavaScript tests | 48 files, 714 test cases (`npm test`) |
| Python voice-server tests | 1 file, 51 functions, 61 static cases (`pytest`) |

## Package entry points

| Entry point | Kind | Runtime exports | Optional/required peers | Role |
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

## Install in a React app or Node

Requires Node.js 24 or later (and React 19 for UI entry points). `@phil8-li/open-note-editor` is not published on the npm registry yet; install from pinned GitHub codeload tarballs.

### Standalone React 19 editor

```sh
npm install \
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

### Headless core or hosted React entry (without UI peers)

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26
```

### Clone and verify locally

```sh
git clone https://github.com/phil8-li/open-note-editor.git
cd open-note-editor
npm ci
npm test
npm run demo
```

See [setup.md](https://phil8-li.github.io/open-note-editor/setup.md) for the full coding-agent runbook.

## License and notices

- Repository source code: [MIT License](https://github.com/phil8-li/open-note-editor/blob/main/LICENSE) (Copyright 2026 Haoyang Li).
- Upstream runtime dependencies @blocknote/core, @blocknote/mantine, and @blocknote/react (0.54.0) are licensed under MPL-2.0.
- Standalone UI uses `@phil8-li/open-design-system` and `@phil8-li/open-icon-library` as optional peers; `./react` and `./core` work without them.
- Bundled landing-page web fonts Instrument Sans and Fragment Mono are licensed under SIL OFL 1.1. Custom editor icon geometry follows Lucide under the ISC License. Fast-justify includes a subset of TeX US-English Liang hyphenation patterns.
- Optional local voice server models are downloaded at runtime from Hugging Face and are not redistributed in the repository.

## Links

- [Compare Open Note Editor with other React block editors](https://phil8-li.github.io/open-note-editor/compare/)
- [Setup guide for coding agents (setup.md)](https://phil8-li.github.io/open-note-editor/setup.md)
- [LLM index (llms.txt)](https://phil8-li.github.io/open-note-editor/llms.txt)
- [GitHub repository](https://github.com/phil8-li/open-note-editor)
- [Integration guide (INTEGRATION.md)](https://github.com/phil8-li/open-note-editor/blob/main/INTEGRATION.md)
- [Local voice server guide (server/README.md)](https://github.com/phil8-li/open-note-editor/blob/main/server/README.md)
- [OpenAI server handler example](https://github.com/phil8-li/open-note-editor/blob/main/examples/format-handler.mjs)
- [Contributing guide (CONTRIBUTING.md)](https://github.com/phil8-li/open-note-editor/blob/main/CONTRIBUTING.md)
- [Report an issue](https://github.com/phil8-li/open-note-editor/issues)
