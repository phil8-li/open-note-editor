# Open Note Editor

A note editor for React 19, and the same notes without a browser. People write in the editor. Programs and AI agents read, check and change the same document in Node.js, through typed operations and proposals that a person can accept in parts.

It is built on BlockNote and ProseMirror. MIT, version 0.3.0. By [Phil Li](https://www.haoyangli.com) (Haoyang Li, `phil8-li`). [Landing page](https://phil8-li.github.io/open-note-editor/) · [Live demo](https://phil8-li.github.io/open-note-editor/demo/) · [Comparison with other editors](https://phil8-li.github.io/open-note-editor/compare/) · [Setup for coding agents](https://phil8-li.github.io/open-note-editor/setup.md) · [llms.txt](https://phil8-li.github.io/open-note-editor/llms.txt)

## Who it is for

- You build a React 19 app with notes or documents, and you want to own the storage, the accounts and the model calls.
- You let an agent or a script change notes, and you need checks, undo and a review step.
- Your users write English, Chinese or both, or they dictate.

## What it does

- **Edit.** Headings, lists, to-dos, toggles, quotes, tables, code, media, colors and links. Slash menu, block menu, keyboard shortcuts, phone layout.
- **Comment on a selection.** The optional [comments entry](docs/COMMENTS.md) puts threads beside the text. Mention a person or an assistant and show the reply in the same thread. Your app handles accounts, storage and replies.
- **Change notes from code.** `./engine` opens a note without a DOM, applies checked operations once, keeps blocks that it does not know, and streams proposals. [Engine](docs/ENGINE.md)
- **Format and keep every word.** A model proposes headings, lists and splits. Your text must stay the same, character by character, or the plan is refused. Only a short section heading can be new. [Formatting](INTEGRATION.md#ai-formatting)
- **Sync, if you want it.** `./sync` keeps offline edits, rebases them, and reports each text that lost its place. You bring the server. [Sync](docs/SYNC.md)
- **Dictate.** Voice notes in English and Chinese, with the exact transcript kept beside the note. Speech runs in the browser's own recognizer or on a local server for Apple Silicon. [Voice](docs/VOICE.md)
- **Stay fast in long notes.** Above 2,000 top-level blocks or 2,000 rows in a table, only content near the view, selection and focus is mounted. [Performance](docs/PERFORMANCE.md)

## What it does not do

It has no backend, no accounts and no storage. It has no CRDT, no Yjs, no shared cursors and no hosted sync. It calls no model by itself. It sends no telemetry. It is not on the npm registry.

## Install

**Pinned commit** — the pinned archive below includes `./library`, `./library.css`, `./toolbar`, `./toolbar.css`, `./comments`, `./comments.css`, `applyApprovedNoteProposal`, `localHeadingPlan` and table row windowing.

`package.json` asks for Node.js 24 or later. The archive of one commit is the package.

For the full editor, install both UI packages. For the [selection toolbar](docs/API.md#selection-toolbar-in-a-custom-surface) alone, omit Open Design System and import `./toolbar.css`.

```sh
npm install \
  https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26 \
  https://codeload.github.com/phil8-li/open-design-system/tar.gz/36762a7c54f5110339369ff8755e227009a12ee2 \
  https://codeload.github.com/phil8-li/open-icon-library/tar.gz/07d136d712383e7906f7e9004ca4657173cbf777
```

For `./engine`, `./sync`, `./core` or your own BlockNote interface with `./react`, install only the editor:

```sh
npm install https://codeload.github.com/phil8-li/open-note-editor/tar.gz/5fa0f9c165daad214f34863acb88e1ef462ace26
```

## Quick start: the editor

This component works as printed in Vite and in Next.js. It opens the saved blocks, and saves after each change.

```tsx
"use client"

import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/style.css"
import { useState } from "react"
import { NoteEditor } from "@phil8-li/open-note-editor"

function readSaved() {
  const key = "workshop"
  if (typeof window === "undefined") return { key }
  for (const name of [key, key + ".recovery"]) {
    try {
      const raw = localStorage.getItem(name)
      if (raw === null) return { key: name }
      const blocks: unknown = JSON.parse(raw)
      if (Array.isArray(blocks) && blocks.every(block =>
        block !== null && typeof block === "object" && typeof block.type === "string"
      )) return { key: name, blocks }
    } catch {
      // Leave unreadable data in place and try the recovery draft.
    }
  }
  return { key: null }
}

export function Notes() {
  const [saved] = useState(readSaved)
  const [error, setError] = useState("")
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "48px 56px" }}>
      {saved.key !== "workshop" && <p>Could not open the original note. Editing a recovery draft.</p>}
      {error && <p role="alert">{error}</p>}
      <NoteEditor
        noteId="workshop"
        label="Workshop notes"
        {...(saved.blocks ? { initialBlocks: saved.blocks } : { initialMarkdown: "## Questions\nWhat should we test next?" })}
        onChange={({ blocks }) => {
          try {
            if (!saved.key) throw new Error()
            localStorage.setItem(saved.key, JSON.stringify(blocks))
            setError("")
          } catch {
            setError("Changes not saved. Storage is full or unavailable. Copy your edits before closing.")
          }
        }}
      />
    </main>
  )
}
```

- Save `blocks`, not Markdown. Blocks keep ids, colors, nesting and content that this version does not know.
- Leave 56 px at the left. The block buttons stand there, and with less space they cover the text.
- `noteId` names the note. A new value opens another note, with a new undo history.
- Dark mode needs both: the class `dark` on `<html>`, and `theme="dark"`.

Next: [add AI formatting](INTEGRATION.md#ai-formatting), [voice](docs/VOICE.md) or [sync](docs/SYNC.md), or read [all props](docs/API.md#noteeditor).

## Quick start: a note in Node.js

Save this as `agent.mjs` and run `node agent.mjs`. An agent proposes two changes. The person accepts one.

```js
import { acceptNoteProposal, createNoteProposal, createNoteSession, extendNoteProposal, finishNoteProposal } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([
  { id: "when", type: "paragraph", content: "We ship on Friday." },
  { id: "who", type: "paragraph", content: "Ana owns the release." },
])

let proposal = createNoteProposal({ id: "p1", author: { kind: "agent", id: "planner" } })
proposal = extendNoteProposal(proposal, session.state.doc, [
  { type: "replaceText", id: "when", from: 11, to: 17, expect: "Friday", text: "Monday" },
  { type: "insert", place: { at: "end" }, blocks: [{ type: "checkListItem", content: "Tell the team" }] },
])
proposal = finishNoteProposal(proposal)

const { transaction, accepted } = acceptNoteProposal(session.state, proposal, ["h1"])
session.dispatch(transaction)
console.log(accepted, session.toMarkdown())

session.undo()
console.log(session.toMarkdown())
```

It prints:

```text
[ 'h1' ] We ship on Monday.

Ana owns the release.
We ship on Friday.

Ana owns the release.
```

`session.toFile()` gives the JSON to store. The same proposal works in the open editor: [Proposals in the editor](docs/ENGINE.md#proposals-in-the-editor).

## Quick start: iOS

`NotesUI` is a Swift package without dependencies for iOS 18. It opens and saves the same JSON, and your app provides the storage.

```swift
import NotesUI
import SwiftUI

struct NotesTab: View {
    let host: any NotesHost
    let drafts: any NoteDraftStoring
    let scope: NoteScope
    @State private var navigation = NotesNavigationState()

    var body: some View {
        NotesFlow(host: host, drafts: drafts, scope: scope, navigation: $navigation).id(scope)
    }
}
```

[What the host does, what is not supported, and how to test it](ios/README.md)

## The ideas in one screen

| Word | Meaning |
| --- | --- |
| Block | One paragraph, heading, list item, table and so on. It has a stable `id` and can hold blocks below it. |
| Operation | One typed change: insert, replace, update, replace text, remove, move. A list of operations is applied completely or not at all, as one undo step. |
| Operation id | A name for one commit. The same id a second time answers `duplicate` and changes nothing, as long as you save the list of applied ids with the note. |
| Proposal | Changes as plain JSON outside the note. Each change is a hunk that a person accepts or rejects. An edit in another block does not break it. |
| Unknown content | A block or property that this version does not know. It shows as a small label and is saved as it was. |
| Conflict | A change that no longer fits. You get it back with a reason, and with its text when text would be lost. |

[How the parts fit together](docs/ARCHITECTURE.md)

## Limits to know first

- Above 2,000 top-level blocks or 2,000 rows in a table, the browser's own search and a screen reader's browse mode see only the mounted content. Use `findNoteText`, or `windowing="off"`.
- A format takes up to 300 blocks and 60,000 characters. One call of the engine takes up to 1,000 operations.
- Sync needs a server that orders the edits. When two people change the same words, one version stays and the other comes back as a conflict. An undo takes back only the own edits.
- Tested in Chromium, and in the WebKit view of macOS. Not tested: the Safari app, Firefox, real phones, a system input method, a screen reader. [Compatibility](docs/COMPATIBILITY.md)

[All limits, and what to do for each error](docs/LIMITS.md)

## Documentation

| Page | Subject |
| --- | --- |
| [INTEGRATION.md](INTEGRATION.md) | What your app owns, AI formatting, an agent's path to a note, an app that has an editor already |
| [docs/ENGINE.md](docs/ENGINE.md), [docs/SYNC.md](docs/SYNC.md), [docs/VOICE.md](docs/VOICE.md) | Guides with samples |
| [docs/API.md](docs/API.md), [docs/EXPORTS.md](docs/EXPORTS.md) | Entries, props and contracts; every public name |
| [docs/LIMITS.md](docs/LIMITS.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Limits and error codes; symptoms and fixes |
| [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md), [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | What was tested; what was measured |
| [docs/MIGRATION.md](docs/MIGRATION.md), [CHANGELOG.md](CHANGELOG.md) | Upgrade, downgrade, rollback; changes |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/HANDOFF.md](docs/HANDOFF.md), [docs/TESTING.md](docs/TESTING.md) | For people who change the package |
| [docs/AUTO-FORMAT-MOTION.md](docs/AUTO-FORMAT-MOTION.md) | What the Auto Format animations must do, on the web and on iOS |
| [ios/README.md](ios/README.md) | NotesUI, the Swift package for iOS 18 |
| [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md) | Rules for coding agents; how to contribute |

Runnable files: [`examples/headless-engine.mjs`](examples/headless-engine.mjs), [`examples/offline-note.mjs`](examples/offline-note.mjs), [`examples/collab-three-peers.mjs`](examples/collab-three-peers.mjs) and the server handler [`examples/format-handler.mjs`](examples/format-handler.mjs). Two complete applications with their own tests: [speech into a shared note](examples/voice-to-document/README.md) and [review of the changes of an assistant](examples/ai-review/README.md).

## Try the demo on your machine

```sh
git clone https://github.com/phil8-li/open-note-editor.git
cd open-note-editor
npm ci
npm run demo
```

Open `http://127.0.0.1:8094`. The format button uses fixed rules, not a model. The page `mobile-studio.html` shows phone and foldable layouts. Try `library.html` for [folders, note cards and moves](docs/API.md#folders-and-note-cards) without an editor.

## License

The code is [MIT](LICENSE), copyright 2026 Haoyang Li. The runtime dependencies `@blocknote/core`, `@blocknote/mantine` and `@blocknote/react` 0.54.0 are MPL-2.0. The optional UI packages are [Open Design System](https://phil8-li.github.io/open-design-system/) and [Open Icon Library](https://phil8-li.github.io/open-icon-library/). Icon paths follow Lucide (ISC). Fast-justify contains a part of the TeX hyphenation patterns for US English. Speech models are downloaded by you from Hugging Face and are not part of this repository. The names `siri-wave` and `gemini` only name two animations and imply no endorsement by Apple Inc. or Google LLC.

The folder pocket and fan of sheets adapt [Rare UI](https://github.com/swamimalode07/rare-ui/blob/3737a455939eeafa60dc3b5950803a55eaa69474/components/ui/folder-component.tsx) by Swami Malode ([MIT notice](src/LICENSE-rare-ui.txt)).
