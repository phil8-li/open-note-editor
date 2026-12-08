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
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/47472d44181a49e4046130139132c7c26db98026 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

For headless formatting, install only the editor and import `@phil8-li/open-note-editor/core`.

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/47472d44181a49e4046130139132c7c26db98026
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
| `@phil8-li/open-note-editor/react` | Mount the shared editor surface with the host’s native BlockNote schema, extensions and portals. Use `useDictationDraft` for a custom toolbar. |
| `dictation` prop | Supply a provider that emits the full transcript so far and supports stop and abort. |

[Integration guide](INTEGRATION.md) covers agent permissions, revision checks and the Command Space migration. The Web Speech processing modes are specified by the [Web Speech API](https://webaudio.github.io/web-speech-api/). The server adapter follows the [OpenAI chat completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).

## Run locally

Use Node 24. Run `npm ci`, then `npm test` and `npm run demo`. Open `http://localhost:8094`. The demo uses a deterministic formatter and a sample transcript. A browser with on-device speech support can also use live dictation.

[MIT license](LICENSE) for this repository's code. The package imports BlockNote from its upstream packages. Its MPL-2.0 terms apply to those dependencies. The standalone UI uses Open Design System and Open Icon Library as peers. The hosted React and core entry points work without those peers.
