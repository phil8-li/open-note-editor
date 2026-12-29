# Integration

How an app uses the editor and the engine safely. For a first run, start with the [README](README.md).

## What your app owns

| Your app | This package |
| --- | --- |
| Accounts, and who may read or write a note | The document, its checks, its undo history |
| Storage, versions and backups of a note | The JSON shape to store, and what it means |
| Which model runs, with which consent and which key | The prompt, the check of the answer, the change |
| The sync server and its database | The offline queue, the rebase, the report of conflicts |
| Consent for the microphone and for a speech service | Recording, transcript, review, insert |

Nothing here checks a permission. A valid operation, plan or batch says that a change is well formed, not that this person may make it. Check the permission on your server before each write.

**Data that leaves the page.** The editor sends nothing by itself. `requestFormat` gives the text to your function. Voice mode talks to the speech server that you name, `http://127.0.0.1:8765` by default, and asks for its state when the voice panel opens. The browser's own recognizer can use a remote service: tell the user, or choose `processing: "on-device"`. No error message or log of the engine or of sync contains note text.

## Store a note

Store the blocks from `onChange`, or the file from `session.toFile()`:

- `blocks` is a plain JSON array. Unknown blocks and properties stay in it as they were.
- A `NoteFile` adds a format name, a schema version and the ids of applied operations. Use it when programs write to the note: the ids stop a repeated commit after a restart. `NoteEditor` takes `file.blocks`.
- Keep the revision number of your database next to the note, and refuse a write for an old revision.
- Markdown is for export. It loses colors, alignment, ids and unknown blocks.

`onChange` runs after each edit. `blocks` and `markdown` are computed when you read them. So wait for a pause, then read and save. The snapshot can contain a word that an input method has not finished.

## AI formatting

### In the editor

Pass `requestFormat`. The editor then shows "Format note", suggestions beside single blocks, and a button for a selection. Your function gets the sources and returns a plan:

```tsx
import { NoteEditor } from "@phil8-li/open-note-editor"

export function FormattedNotes() {
  return (
    <NoteEditor
      noteId="workshop"
      initialMarkdown="Three jobs are open. Check the build. Tell the team."
      requestFormat={async (sources, signal) => {
        const response = await fetch("/api/note-format", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ noteId: "workshop", sources }),
          signal,
        })
        if (!response.ok) throw new Error("Formatting failed. Try again.")
        return response.json()
      }}
    />
  )
}
```

On your server, check the person and the note, then let `proposeNoteFormat` check the model's answer:

```ts
import { proposeNoteFormat } from "@phil8-li/open-note-editor/core"

/** Your model call. It returns the text of the answer. */
declare function runModel(prompt: string, instructions: string): Promise<string>

export async function POST(request: Request) {
  const { sources } = await request.json()
  // Check the account, the right to read this note, and the consent to use this model.
  return Response.json(await proposeNoteFormat(sources, runModel))
}
```

[`examples/format-handler.mjs`](examples/format-handler.mjs) has such a call for the OpenAI chat completions API. The key stays on the server.

What the check guarantees:

- The segments of each block join to the exact original text. A split never cuts an emoji or a combined character. Links, marks, colors and alignment stay.
- Only paragraphs, plain headings, bullets and numbered items are sent. Tables, code, quotes, to-dos, toggles, media, unknown blocks, and the blocks below a paragraph or a list item stay as they are.
- A plan can add a heading of up to 100 characters above a segment. These words are new, so read them in the review. A mention or a formula is one placeholder character that must stay.
- The change is one undo step. By default it applies at once and shows "Undo". `formatReviewMode="dialog"` shows it first.

**While the model works, people can type.** A changed block keeps the person's version, and the other blocks are formatted, a moved block in its new place. The editor says how many blocks it left out because they changed, were deleted, or are there only as a copy. This is the same after a review in the dialog: [the exact rules](docs/ENGINE.md#approve-once). Only when no block is left, the editor says "The note changed. Request a new format." During a composed word, a format waits for the end of the word.

### Without an editor

For a program, the best form is a proposal. It can be stored, shown and accepted in parts, and an edit in another block does not break it:

```js
import { noteFormatSources, proposeNoteFormat } from "@phil8-li/open-note-editor/core"
import { acceptNoteProposal, createNoteFormatProposal, createNoteSession } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([{ id: "a", type: "paragraph", content: "Three jobs are open. Check the build. Tell the team." }])

// Your model call. Here it is a fixed answer.
const runModel = async (prompt, instructions) => JSON.stringify({ blocks: [{ id: "a", segments: [
  { text: "Three jobs are open. ", kind: "paragraph" },
  { text: "Check the build. ", kind: "bulletListItem" },
  { text: "Tell the team.", kind: "bulletListItem" },
] }] })

const plan = await proposeNoteFormat(noteFormatSources(session.state.doc), runModel)
const proposal = createNoteFormatProposal(session.state.doc, plan, { id: "format-1", author: { kind: "agent", id: "formatter" } })
session.dispatch(acceptNoteProposal(session.state, proposal).transaction)
console.log(session.toMarkdown())

// A model that writes other words is refused, and the note does not change.
const rewrite = async () => JSON.stringify({ blocks: [{ id: "a", segments: [{ text: "Launch checklist", kind: "paragraph" }] }] })
await proposeNoteFormat(noteFormatSources(session.state.doc), rewrite).catch(error => console.log(error.message))
```

It prints:

```text
Three jobs are open.

- Check the build.
- Tell the team.
The format could not be checked. Try again. Your note has not changed.
```

The older builders in `./core` return a ProseMirror transaction directly. `createNoteFormatTransaction` needs a note that did not change at all. `createScopedNoteFormatTransaction` and `createSelectionNoteFormatTransaction` need only that the blocks to format did not change. Otherwise they throw "The note changed. Request a new format."

## An agent's path to a note

1. Check that the agent may read the note. Load it with its revision.
2. Open it: `createNoteSession(file)`.
3. Build a proposal from typed operations, or a format proposal. Always pass the document that the agent read, also when people edit meanwhile. Name the author and the sources. Store the proposal as JSON with the note id and the revision.
4. Show a preview to a person: `previewNoteProposal`. For small, safe jobs you can skip this step, but keep the author.
5. Check that the agent or the person may write now. Load the current note.
6. Accept: `acceptNoteProposal`. Show the conflicts. Save with the expected revision. If the revision is old, load again and go back to step 5: the proposal stays usable.

Never let a model write blocks to your database, and never give it a ProseMirror transaction. An operation is checked for known fields, sizes, ids, block types, the values of their properties and the text that it wants to replace. Give the model [the table of block types](docs/ENGINE.md#blocks-for-insert-and-replace).

Printed, handwritten or scanned text comes in the same way: run your own text recognition, then make an `insert` operation or a proposal from its result. The package has no recognition.

If the note is open in an editor, dispatch the transaction there and not in the database: [Proposals in the editor](docs/ENGINE.md#proposals-in-the-editor).

## An app that already has an editor

Take the parts in this order. Each step works alone.

1. **Checks only.** Use `./core` or `./engine` on your server, with your own interface.
2. **Your BlockNote interface.** `./react` exports the BlockNote view and hooks, `useVoiceNote` and `useDictationDraft`, without the two UI packages. Your schema, extensions and styles stay.
3. **The complete editor.** Import `@phil8-li/open-note-editor`. Pass your ProseMirror plugins with `extensions`. Keep comments, mentions, attachments and access rules in your app until you have tested them with the new editor.

Load notes as blocks, not through Markdown. A block type that only your app has shows as "Unsupported block: name. It is kept as saved." and comes back unchanged.

## Bundlers and TypeScript

- Import `@phil8-li/open-note-editor/style.css` once. Its `url()` import leaves BlockNote's styles in their own package. Keep that form when you edit `src/editor.css`.
- With esbuild, set `conditions: ["style"]`, or BlockNote's stylesheet is not found.
- TypeScript: use `moduleResolution: "Bundler"` with `skipLibCheck` or with `ESNext` in `lib`, or `NodeNext` with `skipLibCheck`. With `lib: ["ES2023"]` alone, a declaration of a dependency fails with TS2550. BlockNote's own declarations do not pass `NodeNext`. `./sync`, `./table-layout`, `./format-detector`, `./fast-justify` and `./local-voice` do not use them, so they also work without `skipLibCheck`.
- If TypeScript does not know CSS imports, add the client types of your bundler, for example `"types": ["vite/client"]`.
- The samples of the editor with proposals and with sync import `@blocknote/core` and `@tiptap/pm`. They are dependencies of this package. A package manager that hides those needs them in your `package.json`, in the same versions.
