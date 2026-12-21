# Open Note Editor

A React block editor with a shared formatting contract for people and AI agents. It extracts the content-preserving formatting engine from Command Space and puts persistence, model routing and speech capture behind host interfaces.

- **Edit.** Write and format rich text with headings, lists, quotes, links, tables and code blocks. Load native blocks or Markdown. Save native blocks for fidelity and export Markdown for interchange.
- **Dictate.** Start and stop capture, review the transcript, then add it to the note as text. A host can supply any speech adapter. The optional Web Speech adapter accepts a language and explicit on-device or browser-managed processing.
- **Review the format.** AI proposes headings, lists and block splits. The library checks that the original text and order are preserved, then shows the actual result for approval. Applying it is one undoable change. If the note changed, request a fresh proposal.
- **Use the same checks from an agent.** The headless entry validates sources and model output. It returns a ProseMirror transaction only for the original document snapshot.

## Install

Use Node.js 24 or later. For the standalone editor in a React 19 app, install the editor and its two UI peers together.

```sh
npm install \
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/fca69b4530f6e4f8a901b3365b9d2a4c1a8f7e01 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

For headless formatting, install only the editor and import `@phil8-li/open-note-editor/core`.

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/fca69b4530f6e4f8a901b3365b9d2a4c1a8f7e01
```

In the standalone editor, import the compiled design system CSS and the editor stylesheet. If you bundle with esbuild, include `"style"` in its `conditions` option so it can resolve BlockNote’s stylesheet.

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

Use `onChange` to receive `{ blocks, markdown }`. Pass `editable={false}` for a reader. Use the canonical note identity as `noteId` so document switches reset pending format and voice work. Initial content seeds the editor on mount. Use a new identity or remount explicitly when the host replaces the whole document.

## Model and voice adapters

| Export | Contract |
| --- | --- |
| `@phil8-li/open-note-editor/core` | Use `noteFormatSources`, `proposeNoteFormat`, `readNoteFormatPlan` and `createNoteFormatTransaction` with a compatible BlockNote document. |
| [Server example](examples/format-handler.mjs) | Connect an OpenAI model server-side. Pass the model name explicitly and keep the API key in the host server. |
| `@phil8-li/open-note-editor/browser-speech` | Call `browserDictation({ language: "zh-CN", processing: "on-device" })`. An unsupported browser returns no provider. The browser may require an installed language pack. |
| `@phil8-li/open-note-editor/react` | Mount the shared editor surface with the host’s native BlockNote schema, extensions and portals. Use `useDictationDraft` for a custom toolbar, `useVoiceNote` for custom voice mode chrome and `runBlueprintTransform` for the transformation. |
| `@phil8-li/open-note-editor/local-voice` | Call `createLocalVoiceProvider({ serverUrl, fallbackDictation })` for microphone capture through the local voice server, `checkLocalVoiceServerHealth()` for its status and `transcribeAudioBlob(file)` for a recorded or uploaded clip. |
| `@phil8-li/open-note-editor/blueprint` | Call `runBlueprintTransform({ stageEl, rawEl, formattedEl, rawTranscript, formattedBlocks })`. It has no dependencies. Import `@phil8-li/open-note-editor/blueprint.css` when you use it without `style.css`. |
| `dictation` prop | Supply a provider that emits the full transcript so far and supports stop and abort. Without voice mode it adds plain dictation; with voice mode it is the fallback when the local server is offline. |
| `voice` prop | Pass `true`, local server options or any `VoiceProvider` to turn on voice mode. `voiceServerUrl`, `formatVoice`, `voiceCapture`, `voiceSamples`, `initialVoiceRecords` and `onVoiceRecordSave` adjust it. |

[Integration guide](INTEGRATION.md) covers agent permissions, revision checks and the Command Space migration. The Web Speech processing modes are specified by the [Web Speech API](https://webaudio.github.io/web-speech-api/). The server adapter follows the [OpenAI chat completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).

## Voice mode

Voice mode records speech in English, Chinese or both, keeps the exact words, and turns them into a structured note on your own computer.

1. **Record.** `Voice note` starts the microphone. The bar shows a live level meter, the elapsed time, the language (`Auto · EN + 中文`, `English`, `中文`), the speech engine and `Auto-format`. Words appear as they are recognized.
2. **Transform.** When you stop, the local formatter removes fillers, fixes punctuation and spacing between Chinese and Latin text, and sorts the text into headings, paragraphs, bullet and numbered lists, checklists and quotes. The Blueprint Transformation then draws the raw transcript into the structured note. `Replay transform` plays it again.
3. **Review.** `Formatted`, `Raw` and `Split` show the structured note, the editable raw transcript, or both side by side with numbered matches. Edit a word in `Raw`, then `Re-transform`. The summary line lists the detected languages and polish edits; select it to see each change.
4. **Insert.** `Insert formatted note` adds the blocks as one undoable change. `Insert raw text` adds the words as recognized. Either way, the raw transcript is saved with the note, and Undo in the note does not delete it.
5. **Return to the raw words.** After an insert, the toolbar shows `Formatted | Raw transcript`. The raw view lists every saved transcript with `Copy raw`, `Revert to raw` or `Restore formatted`, `Re-open in voice` and `Delete` (with Undo).

```tsx
<NoteEditor
  noteId={note.id}
  initialVoiceRecords={note.voiceRecords}
  voice={{ serverUrl: "http://127.0.0.1:8765", fallbackDictation: browserDictation({ processing: "on-device" }) }}
  onChange={({ blocks, voiceRecords }) => save(note.id, { blocks, voiceRecords })}
/>
```

`onChange` adds `voiceRecords` when voice mode is on. Store them with the note and pass them back as `initialVoiceRecords`. A record keeps the verbatim `rawTranscript`, any edited raw text, the formatted blocks, the corrections, the engine and the IDs of the blocks it inserted.

The local voice server runs open-source models with MLX on Apple Silicon: Qwen3-ASR 1.7B for speech (0.6B as a fallback) and Qwen3-4B-Instruct for formatting. Audio and text stay on the computer and cost nothing per request. When the server is offline, capture falls back to `fallbackDictation` and formatting falls back to the built-in bilingual rules, and the engine label says so. [Server guide](server/README.md) covers models, flags and measured speed.

## Mobile postures

`@phil8-li/open-note-editor/mobile-posture` is a React-only helper for phone layouts. `useDevicePosture()` returns `iphone-18-pro` (402 × 874 pt), `duo-closed` (iPhone Duo cover, 466 × 678 pt), `duo-open` (iPhone Duo inner screen, 890 × 626 pt, hinge at 437–453 pt) or `desktop`, and mirrors it on `<html data-device-posture>`. Detection order: an explicit `data-device-posture`, dual viewport segments, then the Duo and phone size classes. `useVisualKeyboard()` writes `--mobile-keyboard-inset` and `data-virtual-keyboard` from `visualViewport`. `useScrollMinimize()` reports when a floating bottom bar should minimize and a compact title should appear. `hydratePostureFromQuery()` applies `?posture=…&theme=…&sat=…&sab=…&kbd=…` for deterministic previews and does nothing without them. Switching postures never remounts the editor, so text, caret, undo history and voice state carry across a fold.

`@phil8-li/open-note-editor/mobile-glass.css` holds the Liquid Glass control layer: shared optical tokens, capsule, circle and lens recipes, edge scrims, bottom sheets, grouped rows and the hinge-aware two-pane grid. Use glass on floating controls only, never on note content. Pills and circles opt out of a global `corner-shape: squircle`. Reduced transparency, forced colors and reduced motion have fallbacks.

The demo's phone shell loads in its own chunk on phone postures only, so desktop downloads none of it. `npm run demo` also serves the hardware preview studio at `http://localhost:8094/mobile-studio.html`: live iPhone 18 Pro and iPhone Duo frames, an animated fold and unfold of the same live instance, Light and Dark, a simulated keyboard, and hinge and safe-area guides.

## Run locally

Use Node 24. Run `npm ci`, then `npm run check` and `npm run demo`. Open `http://localhost:8094`. The demo uses a deterministic formatter for `Format with AI`.

For voice mode, run `npm run voice:server` in a second terminal (the first start installs Python 3.12 packages with `uv` and downloads the models into `~/.cache/huggingface`), or run `npm run demo:voice` to build the demo and serve it with the voice server. The demo shows whether the local server is connected. It offers three sample transcripts (`EN + 中文 mixed`, `English product review`, `中文项目复盘`) in `Stream` or `Instant` playback, `Test audio clip` for a WAV, MP3, M4A or WebM file, a `Local model | Bilingual rules` formatter switch, and two notes to check that voice work stays with its note.

[MIT license](LICENSE) for this repository's code. The package imports BlockNote from its upstream packages. Its MPL-2.0 terms apply to those dependencies. The standalone UI uses Open Design System and Open Icon Library as peers. The hosted React and core entry points work without those peers.
