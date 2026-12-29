# Voice

There are two levels:

- **Dictation.** Pass `dictation`. The person speaks, reads the text, and inserts it as plain paragraphs.
- **Voice mode.** Pass `voice`. The person records, the words become a structured note, and the exact transcript stays with the note.

```tsx
import { NoteEditor, type NoteEditorSnapshot } from "@phil8-li/open-note-editor"
import { browserDictation } from "@phil8-li/open-note-editor/browser-speech"

type SavedNote = { id: string } & Pick<NoteEditorSnapshot, "blocks" | "voiceRecords">

export function VoiceNote({ note, save }: { note: SavedNote; save: (note: SavedNote) => void }) {
  return (
    <NoteEditor
      noteId={note.id}
      initialBlocks={note.blocks}
      initialVoiceRecords={note.voiceRecords}
      voice={{ serverUrl: "http://127.0.0.1:8765", fallbackDictation: browserDictation({ processing: "on-device" }) }}
      onChange={({ blocks, voiceRecords }) => save({ id: note.id, blocks, voiceRecords })}
    />
  )
}
```

Store `voiceRecords` with the note. A record has the exact `rawTranscript`, the text the person edited, the formatted blocks, the corrections, the engine and the ids of the inserted blocks.

## What the person sees

1. **Record.** The bar shows the level, the time, the language (automatic, English or Chinese) and the engine. Words appear while they speak.
2. **Transform.** Filler words go, punctuation is corrected, and the text becomes headings, lists, to-dos and quotes.
3. **Review.** "Formatted", "Raw" and "Split". They can edit the raw text and transform again.
4. **Insert** the formatted note or the raw text, as one undo step.
5. **Go back.** "Revert to raw" and "Restore formatted" swap the inserted blocks. A block that the person edited stays, and the other version is added below it.

## Where the speech is recognized

| Engine | How | Where the audio goes |
| --- | --- | --- |
| Local server | `npm run voice:server` in a clone of this repository, on a Mac with Apple Silicon. [Server guide](../server/README.md) | Stays on the computer |
| Browser | `browserDictation({ processing: "on-device" })` | Stays on the device. It needs an installed language pack. |
| Browser | `browserDictation({ processing: "browser-managed" })` | To the service of the browser. Tell the person. |
| Your own | An object with `startCapture`, or `createExternalVoiceProvider` | Where you send it |

The server for speech is a separate Python program, with models of about 4.4 GB on the first start. When it does not run, recording uses `fallbackDictation`, and formatting uses the built-in rules `bilingual-heuristic-v1`. The bar names the engine that is used. `browserDictation` returns `undefined` when the browser has no recognizer.

## Long recordings

During a recording, the editor sends a rolling window of at most 20 seconds for the live words. At the end it sends the whole recording once for the final text. So the upload grows in line with the time: [numbers](PERFORMANCE.md#voice-uploads). Options of the local provider: `interimWindowMs` (20,000, at least 5,000), `interimIntervalMs` (1,600), `micTimeoutMs` (30,000).

In your own `onInterim(text, result)`, `text` is everything so far, and `result` describes only the last window.

## When the server stops

The recording is kept. The panel offers:

- **Try again** sends the same recording again.
- **Save audio** downloads it.
- **Review text** goes on with the live words.
- **Discard** deletes it.

Until then, a new recording is refused, so that it cannot replace the old one. **The audio is only in memory.** A switch to another note, a reload or an unmount loses it. If you want to keep it, read `error.audio`, a `Blob`, from `useVoiceNote`, or from `onError` of your provider.

[All voice errors](LIMITS.md#voice-errors)

## Insert from code

The builders in `./core` make the same transactions without the interface. With an `operationId`, a repeated call inserts nothing:

```js
import { createVoiceBlocksTransaction, formatVoiceTranscriptHeuristic } from "@phil8-li/open-note-editor/core"
import { createNoteSession } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([{ id: "intro", type: "paragraph", content: "Monday sync" }])
const { formattedBlocks } = await formatVoiceTranscriptHeuristic({ rawTranscript: "um we ship on friday" })

const first = createVoiceBlocksTransaction(session.state, formattedBlocks, undefined, { operationId: "take-1" })
session.dispatch(first.transaction)
const again = createVoiceBlocksTransaction(session.state, formattedBlocks, undefined, { operationId: "take-1" })
console.log(first.insertedBlockIds, again.duplicate)
console.log(session.toMarkdown())
```

```text
[ 'take-1/0' ] true
Monday sync

We ship on friday.
```

| Builder | Use |
| --- | --- |
| `createVoiceBlocksTransaction` | Adds formatted blocks at the end |
| `createVoiceInsertAtAnchorTransaction` | Adds them after the block with the words where the recording started. A split can make that a new block, and a moved block takes the place along. Throws `VoiceAnchorStaleError` when the block was deleted, also when a new block has its id |
| `createNoteTranscriptTransaction` | Adds plain paragraphs. Returns null for a repeat |
| `createVoiceReplaceBlocksTransaction` | Swaps inserted blocks. With `expected`, it keeps blocks that the person edited and lists them in `keptBlockIds`. `replaced` always has the text of each removed block |

## Your own provider

`createExternalVoiceProvider` connects a recorder or a service of yours. It calls `onFinal` at most once, drops events after a cancel, and shows progress and gaps of long recordings. [Open Local Voice Runtime](https://github.com/phil8-li/open-local-voice-runtime) fits its session interface; this package does not depend on it.
