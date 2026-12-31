# Set up Open Note Editor

For AI coding agents and developers. Execute the steps in order and show each command before running it. Ask the user before anything that requires API keys, credentials, network model downloads, or paid services. Never invent API keys or substitute an unpublished npm registry name.

**Pinned commit** — the pinned archive below includes `./library`, `./library.css`, `./toolbar`, `./toolbar.css`, `./comments`, `./comments.css`, `applyApprovedNoteProposal`, `localHeadingPlan` and table row windowing.

**Important distribution note:** `@phil8-li/open-note-editor` is not published on the npm registry yet. Install it from the pinned GitHub codeload tarball URLs below. Never invent or swap commit hashes without checking the repository.

- Website: https://phil8-li.github.io/open-note-editor/
- Interactive demo: https://phil8-li.github.io/open-note-editor/demo/
- Repository (MIT): https://github.com/phil8-li/open-note-editor
- Version: 0.3.0
- Pinned `open-note-editor` commit: `5fa0f9c165daad214f34863acb88e1ef462ace26`
- Last updated: 2026-12-31

## 1. Check prerequisites

Run these version checks before installing:

```sh
node --version   # requires v24.0.0 or later
npm --version
git --version    # needed if cloning the repository
```

- **React UI entry points (`.` and `./react`):** require `react` `^19.0.0` and `react-dom` `^19.0.0` in the host app.
- **Optional local voice server (`server/`):** requires an Apple Silicon Mac, `uv` (`uv --version`), and Python 3.12 (downloaded/managed by `uv`).

## 2. Choose an installation path

Pick ONE path based on what the user wants to build.

### Option A: Standalone React 19 editor (in an existing host app)

Install the editor together with its two pinned optional UI peers (`open-design-system` and `open-icon-library`):

```sh
npm install \
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

Then import the compiled design system CSS and the editor stylesheet once in a client component (if bundling with `esbuild`, pass `conditions: ["style"]` so BlockNote's stylesheet resolves):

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

For dark mode, add the `dark` class on `document.documentElement` and pass `theme="dark"` to `NoteEditor`.

### Option B: Headless formatting core (Node.js / AI agents) or hosted `./react`

Neither `./core`, `./engine`, `./sync` nor `./react` imports the optional UI peers. Install only the editor package:

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26
```

Minimal headless validation pattern (for TypeScript, use `Bundler` resolution, or `NodeNext` with `skipLibCheck`):

```ts
import {
  noteFormatSources,
  proposeNoteFormat,
  createNoteFormatTransaction,
} from "@phil8-li/open-note-editor/core"

const sources = noteFormatSources(snapshot)
const plan = await proposeNoteFormat(sources, runModel)
// Throws "The note changed. Request a new format." if snapshot is stale.
const tr = createNoteFormatTransaction(state, snapshot, plan)
```

To open, change, search and save notes in Node.js, or to let a person accept an agent's changes in parts, use `./engine`:

```js
import { createNoteSession } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([{ id: "a", type: "paragraph", content: "We ship on Friday." }])
session.apply([{ type: "replaceText", id: "a", from: 11, to: 17, expect: "Friday", text: "Monday" }], { operationId: "agent-1" })
console.log(session.toMarkdown())
```

Expected output: `We ship on Monday.` Proposals, operations and samples: [docs/ENGINE.md](https://github.com/phil8-li/open-note-editor/blob/main/docs/ENGINE.md). Offline edits and several devices: [docs/SYNC.md](https://github.com/phil8-li/open-note-editor/blob/main/docs/SYNC.md).

For a server-side OpenAI route example, see `examples/format-handler.mjs` (shipped inside the package tarball). Ask the user before configuring any `OPENAI_API_KEY` and keep credentials strictly on the server.

### Option C: Clone the repository to contribute or run the local demo

```sh
git clone https://github.com/phil8-li/open-note-editor.git
cd open-note-editor
npm ci
```

## 3. Verify the installation

- **In a host app (Option A or B):** confirm the headless entry imports cleanly under Node.js 24+:

```sh
node --input-type=module -e 'import * as core from "@phil8-li/open-note-editor/core"; console.log(typeof core.proposeNoteFormat, typeof core.createNoteFormatTransaction)'
```

Expected output: `function function`.

- **In a cloned repository (Option C):** run the build and all JavaScript tests (`48` files, `714` test cases):

```sh
npm test
```

To start the local demo at `http://127.0.0.1:8094` (uses the deterministic client-side formatter, zero LLM calls):

```sh
npm run demo
```

If you modify `src/` inside a clone, run `npm run build` and keep `dist/` committed so pinned GitHub tarball installs stay in sync. Do not alter `package.json#files` or `package.json#exports` without updating `test/package-entrypoints.test.mjs`.

## 4. Optional: Local Apple Silicon MLX voice server

Ask the user before starting the server for the first time, because it installs Python 3.12 packages with `uv` and downloads about **4.4 GB** of open-weight models (`mlx-community/Qwen3-ASR-1.7B-8bit` and `mlx-community/Qwen3-4B-Instruct-2507-4bit`) into `~/.cache/huggingface`.

```sh
node scripts/voice-server.mjs --check   # verify uv, Python 3.12, and imports
npm run voice:server                    # serves http://127.0.0.1:8765 (localhost CORS only)
npm run demo:voice                      # builds demo and serves :8094 + :8765
```

Run the Python server unit tests (61 static cases, no GPU or model download required):

```sh
cd server && uv run pytest test_server.py -q
```

## 5. Entry points quick reference

| Entry point | Runtime exports | Purpose |
| --- | --- | --- |
| `@phil8-li/open-note-editor` | 133 | Standalone NoteEditor component, voice UI, hooks, transitions, detector, and Fast-justify |
| `@phil8-li/open-note-editor/react` | 184 | Hosted BlockNote surface and hooks (useDictationDraft, useVoiceNote) without ODS or OIL |
| `@phil8-li/open-note-editor/comments` | 8 | Optional selection comments, mentions and reusable thread cards |
| `@phil8-li/open-note-editor/toolbar` | 1 | Optional selection toolbar for a hosted BlockNote surface |
| `@phil8-li/open-note-editor/core` | 146 | Headless formatting, validation, ProseMirror transactions, detector, voice formatter, and Fast-justify |
| `@phil8-li/open-note-editor/engine` | 36 | Notes without a page: checked operations, proposals with partial acceptance and per-hunk provenance, schema versions, search, and Markdown export |
| `@phil8-li/open-note-editor/sync` | 8 | Optional offline edits and several devices, with a server that you provide |
| `@phil8-li/open-note-editor/browser-speech` | 1 | browserDictation adapter for the Web Speech API |
| `@phil8-li/open-note-editor/local-voice` | 9 | Local MLX voice server client, health check, metering, and audio-blob transcription |
| `@phil8-li/open-note-editor/format-detector` | 6 | Four bilingual structural opportunity detectors for note blocks and selections |
| `@phil8-li/open-note-editor/transitions` | 12 | Unified transition dispatcher (siri-wave, gemini, blueprint, ink, plus legacy aliases) |
| `@phil8-li/open-note-editor/siri-wave` | 27 | Default WebGL2 wavefront transition with DOM fallback and press anticipation |
| `@phil8-li/open-note-editor/gemini` | 16 | Shimmer and feathered vertical reveal transition |
| `@phil8-li/open-note-editor/blueprint` | 16 | Dotted SVG wireframe and heading glyph outline transition |
| `@phil8-li/open-note-editor/ink` | 6 | Monochrome reading-order brush transition (WebGL2 with DOM fallback and press gather) |
| `@phil8-li/open-note-editor/content-transform` | 45 | Shared content-unit extraction, matching, StyleLedger, and reduced-motion crossfade |
| `@phil8-li/open-note-editor/fast-justify` | 19 | Bilingual Knuth-Plass justification engine and ProseMirror plugin |
| `@phil8-li/open-note-editor/library` | 10 | Paper folders, note cards and moves by drag, keyboard or menu |
| `@phil8-li/open-note-editor/mobile-posture` | 18 | React-only phone and foldable posture hooks (useDevicePosture, useVisualKeyboard, useScrollMinimize) |

Legacy aliases ./siri (11 exports) and ./waves (21 exports) delegate to ./siri-wave; ./table-layout (8 exports) exposes table layout and measurement helpers. Every public name is in docs/EXPORTS.md. Twelve CSS exports ship alongside ./package.json: ./style.css, ./toolbar.css, ./comments.css, ./siri-wave.css, ./gemini.css, ./blueprint.css, ./ink.css, ./siri.css, ./waves.css, ./fast-justify.css, ./mobile-glass.css, and ./library.css (35 package.json exports total).

## 6. If a step fails

- **Stop and report the exact failing command and its last lines of output.** Do not guess alternative package names, commit hashes, or private APIs.
- **`E404` on `npm install @phil8-li/open-note-editor`:** the package is not published on npm yet; use the `codeload.github.com` tarball URLs in Section 2.
- **Node version mismatch:** switch to Node.js 24 or later (`package.json#engines` requires `>=24`).
- **CSS import error in `esbuild`:** add `conditions: ["style"]` to your build options so `@blocknote/mantine/style.css` resolves. Keep `@import url(...)` syntax inside `src/editor.css`.
- **TypeScript errors with BlockNote declarations in `./react`, `./core` or `./engine`:** use `moduleResolution: "Bundler"`, or enable `skipLibCheck: true` when using `NodeNext`.
- **Voice server `503` or `404` from a remote origin:** `503` means models are still loading; CORS allows `localhost` and `127.0.0.1` only.

## Related links

- [Overview (Markdown)](https://phil8-li.github.io/open-note-editor/index.md)
- [Compare editors and FAQ](https://phil8-li.github.io/open-note-editor/compare/index.md)
- [LLM index (llms.txt)](https://phil8-li.github.io/open-note-editor/llms.txt)
- [Integration guide](https://github.com/phil8-li/open-note-editor/blob/main/INTEGRATION.md)
- [Local voice server guide](https://github.com/phil8-li/open-note-editor/blob/main/server/README.md)
- [Contributing guide](https://github.com/phil8-li/open-note-editor/blob/main/CONTRIBUTING.md)
