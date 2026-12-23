# Open Note Editor

Open-source React 19 block editor built on BlockNote and ProseMirror with exact-text AI formatting, three content-only transitions, bilingual Fast-justify, voice notes, and a headless core.

[Landing page](https://phil8-li.github.io/open-note-editor/) · [Interactive demo](https://phil8-li.github.io/open-note-editor/demo/) · [Setup for agents (`setup.md`)](https://phil8-li.github.io/open-note-editor/setup.md) · [Compare editors & FAQ](https://phil8-li.github.io/open-note-editor/compare/) · [`llms.txt`](https://phil8-li.github.io/open-note-editor/llms.txt)

Created by [Haoyang (Phil) Li](https://github.com/phil8-li). Package `@phil8-li/open-note-editor` (`v0.2.0`, MIT for repository code; upstream `@blocknote/*` runtime dependencies are MPL-2.0). Persistence, note identity, model routing, and speech capture stay behind host interfaces.

## What it does

- **Edit.** Write rich text with 16 featured block types (10 convertible via Turn into), 7 extra slash-menu entries (H4–H6, Toggle H1–H3, Emoji), 5 inline styles, links, tables, code blocks, and a 2×10 color swatch grid. Load native blocks or Markdown; save native blocks for fidelity and export Markdown for interchange.
- **Format without rewriting words.** AI proposes headings (H2/H3), lists, and block splits across a whole note, a single detected block pill, or a selection. The validator checks `segments.map(s => s.text).join("") === source.text` and `Intl.Segmenter` grapheme boundaries, slices native ProseMirror fragments to preserve inline marks, and applies one atomic `closeHistory` transaction. Inline mode (`formatReviewMode="inline"`, default) shows a snapshot-guarded `Formatted · Undo` chip that clears after later edits; `formatReviewMode="dialog"` opens an explicit preview dialog. If the note changed while the model ran, request a fresh proposal.
- **Animate content only.** Three zero-dependency, SSR-safe transition engines animate text pixels without container washes or background glow: `siri-wave` (default, 980 ms forward / 680 ms reverse, WebGL2 refractive wavefront with DOM fallback), `gemini` (920 ms / 640 ms), and `blueprint` (900 ms / 640 ms). Legacy aliases `siri` and `waves` delegate to `siri-wave`. Every style collapses to a 160 ms crossfade under `prefers-reduced-motion`.
- **Justify bilingual prose.** `@phil8-li/open-note-editor/fast-justify` runs Knuth-Plass dynamic line breaking with `latin`, `mixed`, and `cjk` script routing, optical hanging punctuation, strict CJK Kinsoku rules, and a subset of TeX US-English Liang hyphenation patterns (off in live editing). Modes are `left`, `fast-justify` (default), and `native-justify`, with automatic fallback to `left` below `34em`.
- **Dictate and record voice notes.** Use plain dictation (`dictation` prop) or full Voice Mode (`voice` prop) for English, Chinese, and code-switching. Verbatim `rawTranscript` records stay attached to the note across formatting and Undo. Ships `browserDictation` (Web Speech API, explicit `on-device` or `browser-managed` processing), the in-browser `bilingual-heuristic-v1` formatter, and an optional local Apple Silicon MLX voice server in `server/`.
- **Run the same checks from an agent.** `@phil8-li/open-note-editor/core` (144 runtime exports, zero React or UI peer imports) validates sources and model output in Node.js and returns a ProseMirror transaction only for the original document snapshot.

## Who it is for

- Frontend and full-stack engineers building React 19 or Next.js note and document applications who want to own storage, auth, and model routing.
- Teams wiring AI agents into BlockNote or ProseMirror documents with strict exact-text preservation and stale-snapshot checks.
- Products handling English, Chinese, or mixed notes that benefit from inline Knuth-Plass justification or local-first voice notes.

Open Note Editor bundles 4 runtime dependencies (`@blocknote/core`, `@blocknote/mantine`, `@blocknote/react` `0.54.0`, and `@tiptap/pm` `3.31.3`) and zero Yjs or CRDT collaboration dependencies. See the [comparison page](https://phil8-li.github.io/open-note-editor/compare/) for trade-offs against upstream BlockNote, Tiptap, Plate, Lexical, Editor.js, and hosted note apps.

## Install

Use Node.js 24 or later. `@phil8-li/open-note-editor` is not published on the npm registry yet; install it from pinned GitHub codeload tarballs.

For the standalone editor in a React 19 app, install the editor and its two pinned optional UI peers together:

```sh
npm install \
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/afe6826633284a389e6334014705b84dce8fab92 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

For headless formatting (`@phil8-li/open-note-editor/core`) or hosted React (`@phil8-li/open-note-editor/react`) without the UI peers, install only the editor:

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/afe6826633284a389e6334014705b84dce8fab92
```

In the standalone editor, import the compiled design system CSS and the editor stylesheet once. If you bundle with esbuild, include `"style"` in its `conditions` option so it can resolve BlockNote’s stylesheet.

```tsx
"use client"

import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/style.css"
import { NoteEditor } from "@phil8-li/open-note-editor"

export function Notes() {
  return (
    <NoteEditor
      noteId="workshop"
      label="Workshop notes"
      initialMarkdown={"## Questions\nWhat should we test next?"}
      requestFormat={async (sources, signal) => {
        const response = await fetch("/api/note-format", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ noteId: "workshop", sources }),
          signal,
        })
        if (!response.ok) throw new Error("Formatting failed")
        return response.json()
      }}
    />
  )
}
```

Import the package stylesheet once. Its `url()` import keeps BlockNote's relative styles in the upstream package when Tailwind processes the host CSS. The host CSS bundler then resolves those imports. Keep that URL form when editing `src/editor.css`.

In dark mode, put the `dark` class on the host document element and pass `theme="dark"` to `NoteEditor`. The class sets the design system colors for the toolbar and dialogs. The prop sets the BlockNote theme.

Use `onChange` to receive `{ blocks, markdown }` (plus `voiceRecords` when voice mode is enabled). Pass `editable={false}` for a reader. Use the canonical note identity as `noteId` so document switches reset pending format and voice work. Initial content seeds the editor on mount. Use a new identity or remount explicitly when the host replaces the whole document.

## Entry points and adapters

`package.json` exposes 25 exports: 16 JS/TS entry points (including `./table-layout` and `./mobile-posture`), 8 CSS stylesheets (`./style.css`, `./siri-wave.css`, `./gemini.css`, `./blueprint.css`, `./siri.css`, `./waves.css`, `./fast-justify.css`, `./mobile-glass.css`), and `./package.json`.

| Export or prop | Runtime exports | Contract |
| --- | ---: | --- |
| `@phil8-li/open-note-editor` | 127 | Standalone `NoteEditor`, voice UI, hooks, transitions, detector, and Fast-justify (requires optional ODS and OIL peers). |
| `@phil8-li/open-note-editor/react` | 178 | Hosted BlockNote surface (`NoteEditorSurface`, `NoteEditorBody`, `useCreateNoteEditor`) plus `useDictationDraft` and `useVoiceNote` without UI peers. |
| `@phil8-li/open-note-editor/core` | 144 | Node and SSR-safe `noteFormatSources`, `proposeNoteFormat`, `readNoteFormatPlan`, `createNoteFormatTransaction`, scoped/selection builders, detector, voice formatter, and Fast-justify. |
| `@phil8-li/open-note-editor/browser-speech` | 1 | `browserDictation({ language: "zh-CN", processing: "on-device" })`. Unsupported browsers return no provider; on-device mode may require an installed language pack. |
| `@phil8-li/open-note-editor/local-voice` | 9 | `createLocalVoiceProvider({ serverUrl, fallbackDictation })`, `checkLocalVoiceServerHealth()`, metering helpers, and `transcribeAudioBlob(file)`. |
| `@phil8-li/open-note-editor/format-detector` | 6 | `detectFormatOpportunities` (`ordinal-steps`, `parallel-list`, `dense-paragraph`, `section-heading`), `detectSelectionFormatOpportunity`, and `detectExecutableSelectionFormat`. |
| `@phil8-li/open-note-editor/transitions` | 12 | `runFormatTransition`, `normalizeFormatTransitionStyle`, and `FORMAT_TRANSITION_DURATIONS`. |
| `@phil8-li/open-note-editor/siri-wave` | 27 | Default WebGL2 refractive wavefront transition with DOM fallback and `startSiriWaveAnticipation`. Legacy aliases `./siri` (11) and `./waves` (21) delegate here. |
| `@phil8-li/open-note-editor/gemini` | 16 | Shimmer lines and feathered vertical reveal transition (zero runtime dependencies). |
| `@phil8-li/open-note-editor/blueprint` | 16 | `runBlueprintTransform({ stageEl, rawEl, formattedEl, rawTranscript, formattedBlocks })` (zero runtime dependencies; import `./blueprint.css` without `style.css`). |
| `@phil8-li/open-note-editor/content-transform` | 45 | Shared content-unit extraction, matching, `StyleLedger`, and `runReducedMotionCrossfade`. |
| `@phil8-li/open-note-editor/fast-justify` | 19 | Bilingual Knuth-Plass justification engine and ProseMirror plugin (import `./fast-justify.css` without `style.css`). |
| `@phil8-li/open-note-editor/mobile-posture` | 18 | React-only phone and foldable posture hooks (`useDevicePosture`, `useVisualKeyboard`, `useScrollMinimize`, `hydratePostureFromQuery`). |
| [Server example](examples/format-handler.mjs) | — | Connect an OpenAI model server-side via `formatNoteWithOpenAI`. Pass the model name explicitly and keep the API key in the host server. |
| `dictation` prop | — | Supply a provider emitting the transcript so far with stop and abort. Without voice mode it adds plain dictation; with voice mode it acts as the offline fallback. |
| `voice` prop | — | Pass `true`, local server options, or any `VoiceProvider`. Adjust with `voiceServerUrl`, `formatVoice`, `voiceCapture`, `voiceSamples`, `initialVoiceRecords`, and `onVoiceRecordSave`. |

[Integration guide](INTEGRATION.md) covers agent permissions, revision checks, and host migration notes. Formatting requests cap at 300 source blocks, 60,000 total characters, 600 output segments, and 200,000-character model JSON responses; tables, code blocks, quotes, checklists, toggles, media, dividers, and nested groups are left untouched.

The Web Speech processing modes are specified by the [Web Speech API](https://webaudio.github.io/web-speech-api/). The server adapter follows the [OpenAI chat completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).

## Voice mode

Voice mode records speech in English, Chinese, or both, keeps the exact words, and turns them into a structured note on your own computer.

1. **Record.** `Record voice` (or `Resume voice draft` when a draft exists) starts the microphone. The bar shows a live level meter, elapsed time, language (`Auto · EN + 中文`, `English`, `中文`), speech engine, and `Auto-format`. Words appear as they are recognized.
2. **Transform.** When you stop, the local formatter removes fillers, fixes punctuation and spacing between Chinese and Latin text, and sorts the text into headings (H2/H3), paragraphs, bullet and numbered lists, checklists, and quotes. A content-only transition draws the raw transcript into the structured note; `Replay transform` plays it again.
3. **Review.** `Formatted`, `Raw`, and `Split` show the structured note, the editable raw transcript, or both side by side with numbered source-span matches. Edit a word in `Raw`, then `Re-transform`. Select the summary line to inspect each detected language and polish edit.
4. **Insert.** `Insert formatted note` adds the blocks as one undoable change. `Insert raw text` adds the words as recognized. Either way, the raw transcript is saved with the note, and Undo in the note does not delete it.
5. **Return to the raw words.** After an insert, the toolbar shows `Formatted | Raw transcript`. The raw view lists every saved transcript with `Copy raw`, `Revert to raw` or `Restore formatted`, `Re-open in voice`, and `Delete` (with Undo).

```tsx
<NoteEditor
  noteId={note.id}
  initialVoiceRecords={note.voiceRecords}
  voice={{ serverUrl: "http://127.0.0.1:8765", fallbackDictation: browserDictation({ processing: "on-device" }) }}
  onChange={({ blocks, voiceRecords }) => save(note.id, { blocks, voiceRecords })}
/>
```

`onChange` adds `voiceRecords` when voice mode is on. Store them with the note and pass them back as `initialVoiceRecords`. A record keeps the verbatim `rawTranscript`, any edited raw text, the formatted blocks, the corrections, the engine, and the IDs of the blocks it inserted.

The optional local voice server runs open-weight models with MLX on Apple Silicon: `mlx-community/Qwen3-ASR-1.7B-8bit` for speech (`0.6B` and `whisper-large-v3-turbo-asr-fp16` as fallbacks) and `mlx-community/Qwen3-4B-Instruct-2507-4bit` for formatting (about 4.4 GB initial download). Audio and text stay on the computer. When the server is offline, capture falls back to `fallbackDictation` and formatting falls back to the built-in `bilingual-heuristic-v1` rules, and the engine label reports the active mode. [Server guide](server/README.md) covers models, endpoints, settings, and flags.

## Mobile postures

`@phil8-li/open-note-editor/mobile-posture` is a React-only helper for phone layouts. `useDevicePosture()` returns `iphone-18-pro` (402 × 874 pt), `duo-closed` (iPhone Duo cover, 466 × 678 pt), `duo-open` (iPhone Duo inner screen, 890 × 626 pt, hinge at 437–453 pt) or `desktop`, and mirrors it on `<html data-device-posture>`. Detection order: an explicit `data-device-posture`, dual viewport segments, then the Duo and phone size classes. `useVisualKeyboard()` writes `--mobile-keyboard-inset` and `data-virtual-keyboard` from `visualViewport`. `useScrollMinimize()` reports when a floating bottom bar should minimize and a compact title should appear. `hydratePostureFromQuery()` applies `?posture=…&theme=…&sat=…&sab=…&kbd=…` for deterministic previews and does nothing without them. Switching postures never remounts the editor, so text, caret, undo history and voice state carry across a fold.

`@phil8-li/open-note-editor/mobile-glass.css` holds the Liquid Glass control layer: shared optical tokens, capsule, circle and lens recipes, edge scrims, bottom sheets, grouped rows and the hinge-aware two-pane grid. Use glass on floating controls only, never on note content. Pills and circles opt out of a global `corner-shape: squircle`. Reduced transparency, forced colors and reduced motion have fallbacks.

The demo's phone shell loads in its own chunk on phone postures only, so desktop downloads none of it. `npm run demo` also serves the hardware preview studio at `http://localhost:8094/mobile-studio.html`: live iPhone 18 Pro and iPhone Duo frames, an animated fold and unfold of the same live instance, Light and Dark, a simulated keyboard, and hinge and safe-area guides.

## Run locally

Use Node.js 24 or later. Run `npm ci`, then `npm run check` (TypeScript check + 28 JavaScript test files, 358 test cases) and `npm run demo`. Open `http://127.0.0.1:8094`. `Format note` (tooltip: `Format with AI`) uses a deterministic formatter (`draftStructure`) validated through `proposeNoteFormat` with no live LLM call.

For the local voice server on Apple Silicon (Python 3.12 + `uv`), run `npm run voice:server` in a second terminal (the first start installs packages and downloads models into `~/.cache/huggingface`), or run `npm run demo:voice` to build the demo and serve both `127.0.0.1:8094` and `127.0.0.1:8765`. The demo shows whether the local server is connected, ships four sample notes (`Editorial essay`, `Product review`, `EN + 中文 sync`, `Voice mode sync`) and three bilingual voice transcript samples (`EN + 中文 mixed`, `English product review`, `中文项目复盘`) in `Stream` or `Instant` playback, supports `Test audio clip` for local WAV/MP3/M4A/WebM uploads (up to 200 MB on the local server), and includes a `Local model | Bilingual rules` formatter switch.

You can also try the client-side editor directly in the browser on the [live interactive demo](https://phil8-li.github.io/open-note-editor/demo/). On static hosting, formatting uses `draftStructure`, voice formatting uses `bilingual-heuristic-v1`, microphone capture uses the browser Web Speech API when started, and no localhost polling or audio upload occurs.

## Maintainer handoff

The `./table-layout` export (`@phil8-li/open-note-editor/table-layout`) offers pure column counting, width planning, nested table lookup and an optional DOM measurement helper. It understands colspan and uses the content box.

Read the [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md) and [test guide](docs/TESTING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for prerequisites, testing (`npm test`, plus `cd server && uv run pytest test_server.py -q` for the 61 Python static test cases), keeping committed `dist/` synchronized when editing `src/`, and building the static site (`npm run build:site`). Report bugs or request features in [GitHub Issues](https://github.com/phil8-li/open-note-editor/issues).

## License and attributions

- [MIT license](LICENSE) for this repository's code (Copyright © 2026 Haoyang Li).
- Upstream runtime dependencies `@blocknote/core`, `@blocknote/mantine`, and `@blocknote/react` (`0.54.0`) are licensed under MPL-2.0.
- The standalone UI uses [Open Design System](https://github.com/phil8-li/open-design-system) and [Open Icon Library](https://github.com/phil8-li/open-icon-library) as optional peers; `./react` and `./core` work without those peers.
- Custom editor icon paths follow Lucide geometry under the ISC License. Fast-justify embeds a subset of TeX US-English Liang hyphenation patterns.
- Optional local voice server models are downloaded at runtime from Hugging Face and are not redistributed in this repository.
- Transition preset names `Siri Wave` and `Gemini` are descriptive API identifiers only and do not imply endorsement by or affiliation with Apple Inc. or Google LLC.
