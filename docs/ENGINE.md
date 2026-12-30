# The engine

`@phil8-li/open-note-editor/engine` works on a note without a page: open, read, change, propose, search, export. It needs no DOM and imports no React. It uses the same ProseMirror document as the editor, so there is one document model and not two.

## Open, change, save

```js
import { createNoteSession } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([
  { id: "title", type: "heading", props: { level: 2 }, content: "Launch" },
  { id: "when", type: "paragraph", content: "We ship on Friday." },
])

const add = [{ type: "insert", place: { after: "when" }, blocks: [{ type: "checkListItem", content: "Tell the team" }] }]
console.log(session.apply(add, { operationId: "agent-7", author: { kind: "agent", id: "planner" } }).status)
console.log(session.apply(add, { operationId: "agent-7" }).status)
console.log(session.toMarkdown())

const file = session.toFile()
console.log(file.schemaVersion, file.blocks.length, file.appliedOperations)
```

```text
applied
duplicate
## Launch

We ship on Friday.

- [ ] Tell the team
1 3 [ 'agent-7' ]
```

`createNoteSession` holds a ProseMirror `state` with undo history and a list of applied operation ids. It takes an array of blocks, or a `NoteFile` from `toFile()`. Extra fields of the file stay in it.

If you have your own `EditorState`, use the parts: `openNote`, `applyNoteOperations`, `noteBlocks`, `noteToMarkdown`. Each function returns a new value or a transaction, and changes nothing by itself.

## Operations

| `type` | Fields | Effect |
| --- | --- | --- |
| `insert` | `place`, `blocks` | Adds blocks |
| `replace` | `id`, `blocks` | Puts blocks in the place of one block and of all that is below it. The first new block without an id keeps the old id. |
| `update` | `id`, `blockType` and/or `props` | Changes the type or the properties. The content and the blocks below stay. |
| `replaceText` | `id`, `from`, `to`, `expect`, `text`, and `cell` for a table | Changes a range in the block's own text, or in one cell. `expect` must be the text that is there now. |
| `remove` | `ids` | Removes blocks and what is below them |
| `move` | `ids`, `place` | Moves blocks |

- `place` is one of `{ before: id }`, `{ after: id }`, `{ inside: id }`, `{ at: "start" }` or `{ at: "end" }`.
- `from` and `to` count UTF-16 units, as `String.slice` does. A mention or a formula counts as one unit.
- `cell` is `[row, column]`, both from 0, as in `content.rows[row].cells[column]`. `from` and `to` then count in that cell. To add or remove a row, replace the table.
- A list of operations runs in order. If one fails, `applyNoteOperations` throws a `NoteOperationError` with the `index` of the operation, and nothing changed.
- By default `status` is `applied`, `duplicate` or `unchanged`. Only `applied` has a `transaction` and `blockIds`.
- One call is one undo step. A letter that the person types right after it is the next one.

### Blocks for `insert` and `replace`

| `type` | `content` | Properties, besides the common ones |
| --- | --- | --- |
| `paragraph`, `bulletListItem`, `toggleListItem` | Inline | |
| `numberedListItem` | Inline | `start`: number |
| `checkListItem` | Inline | `checked`: boolean |
| `heading` | Inline | `level`: 1 to 6, `isToggleable`: boolean |
| `quote` | Inline | Only the two colors |
| `codeBlock` | Text | `language`, no common ones |
| `table` | `{ type: "tableContent", rows: [{ cells: ["A", "B"] }] }` | Only `textColor` |
| `image`, `video` | None | `url`, `name`, `caption`, `showPreview`: boolean, `previewWidth`: number, `backgroundColor`, `textAlignment` |
| `audio`, `file` | None | `url`, `name`, `caption`, `backgroundColor`, and `showPreview` for `audio` |
| `divider` | None | |

The common properties are `textColor`, `backgroundColor` and `textAlignment` (`left`, `center`, `right`, `justify`). Inline content is a string, or an array of `{ type: "text", text, styles: { bold: true } }` and `{ type: "link", href, content }`. Each block can have `children`.

A type that is not in the table, an inline item in another form, or a wrong value of a property is refused with `schema-rejected`: a person could not read it. Unknown content that the note has already can be repeated. A property or a style that this version does not know is kept.

### Commit once

Give an `operationId` to each commit that a network or a queue can repeat. Then:

- The new top-level block number `n` gets the id `<operationId>/<n>`, and a new block below one gets `<operationId>/n<k>`.
- By default the same id again answers `duplicate`, when the list of applied ids has it or when such a block is in the note.

The list of ids is a ProseMirror plugin, `createNoteOperationLedger()`. A session has it. The editor does not, so add it there: see below. Without the plugin, a repeat after the person removed all new blocks inserts them again, and a repeated `replaceText` can only be stopped by its `expect`. The plugin remembers up to 10,000 ids, also after undo.

**Save the ids with the note.** They are only in memory. `toFile()` has them. In the editor, `appliedNoteOperations(state)` gives them, and `createNoteOperationLedger({ applied })` takes them back after a reload. The list belongs to one note: give each note its own editor with `key={noteId}`. When one editor opens another note, the plugin starts again with the ids that it got at first.

### Strict operation ids

If two jobs accidentally share an id, the default ledger treats the second as a retry even when the text differs. To catch that, open the session with `strict` and a stable `documentId` from your app. Keep that id across restarts. When you receive a command, pass its intended document id too; otherwise the session assumes its own.

```js
import { createNoteSession } from "@phil8-li/open-note-editor/engine"

const strict = { documentId: "list-3" }
const session = createNoteSession([{ id: "a", type: "paragraph", content: "Colors" }], { strict })
const add = content => [{ type: "insert", place: { after: "a" }, blocks: [{ type: "paragraph", content }] }]
const command = { operationId: "job-7", strict }
console.log(session.apply(add("red"), command).status)
const saved = JSON.parse(JSON.stringify(session.toFile()))
const reopened = createNoteSession(saved, { strict })
console.log(reopened.apply(add("red"), command).status)
const result = reopened.apply(add("blue"), command)
console.log(result.status, result.reason)

// Migration: an older file may have only the list of applied ids.
const { blocks, appliedOperations, format, schemaVersion } = saved
const upgraded = createNoteSession({ blocks, appliedOperations, format, schemaVersion }, { strict })
const old = upgraded.apply(add("red"), command)
console.log(old.status, old.reason)
```

```text
applied
duplicate
conflict payload-mismatch
unknown legacy-id-only
```

A strict ledger compares the submitted list of operations as JSON, with object keys in order. Array order matters, including in `ids` and table rows. A key with `undefined` is omitted, and `NaN`, `Infinity` and `null` serialize to JSON `null` and share a digest. Strict operations must be plain JSON data (no class instances, getters, non-enumerable properties or custom `toJSON`; `Date` serializes to ISO text). A block id or time you send inside a block counts; generated ids, execution time, `author` and `newId` do not. Resend the same representation: a string and an array of styled text are different. The ledger saves a digest (the first 128 bits of SHA-256), not the text.

| Status | Reason | What to do |
| --- | --- | --- |
| `conflict` | `payload-mismatch` | Check which job used this id. Compare `expectedDigest` and `actualDigest` with the jobs you sent. |
| `conflict` | `document-mismatch` | Check the destination and any copied file: `expectedDocumentId` and `actualDocumentId` differ. |
| `unknown` | `legacy-id-only` | The id was saved without a digest. Check the earlier write. |
| `unknown` | `ledger-evicted` | This id may have left the bounded ledger. Check the note before sending a new command. |
| `unknown` | `no-evidence` | A block has an id from this operation, but there is no record of the payload. Recover the matching ledger. |
| `unknown` | `no-ledger` | Install a strict ledger in this editor. |

Neither `conflict` nor `unknown` makes a transaction, changes the history or notifies listeners. **Do not retry with a fresh id until you know the edit is missing.** Local edits without an id still work in a strict session; they have no retry protection.

In an editor, install `createNoteOperationLedger({ strict, applied, record })`. Save `noteOperationLedgerRecord(state)` as `record`, `appliedNoteOperations(state)` as `applied` and the blocks from that same state together. Pass `{ operationId, strict }` to `applyNoteOperations`. With a strict ledger but no `strict` on that call, a refusal throws `invalid-operation` instead of returning a new status to older code. A strict call needs both ids. [Limits and sync](LIMITS.md#known-limits)

## Proposals

A proposal holds changes as plain JSON beside the note. The note does not change until someone accepts. You can store it, send it, show it, and accept a part of it.

```js
import {
  acceptNoteProposal, appendNoteProposalText, createNoteProposal, createNoteSession, extendNoteProposal,
  finishNoteProposal, noteBlocks, noteToMarkdown, previewNoteProposal,
} from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([
  { id: "when", type: "paragraph", content: "We ship on Friday." },
  { id: "who", type: "paragraph", content: "Ana owns the release." },
])
// The document that the assistant reads. Keep it until the last change has arrived.
const read = session.state.doc

let proposal = createNoteProposal({
  id: "p1",
  author: { kind: "agent", id: "writer", name: "Writer" },
  sources: [{ id: "s1", title: "Release plan", url: "https://example.com/plan" }],
})
proposal = extendNoteProposal(proposal, read, [
  { type: "replaceText", id: "when", from: 11, to: 17, expect: "Friday", text: "Monday" },
  { type: "replaceText", id: "who", from: 0, to: 3, expect: "Ana", text: "Bo" },
])

// Text that arrives in pieces: an open hunk grows until the proposal is finished.
const note = [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "" }] }]
proposal = extendNoteProposal(proposal, read, note, { open: true })
for (const piece of ["Tell ", "the ", "team."]) proposal = appendNoteProposalText(proposal, "h3", piece)
proposal = finishNoteProposal(proposal)

const preview = previewNoteProposal(session.state, proposal)
console.log(noteToMarkdown(noteBlocks(preview.doc)))

// Before the review ends, the person changes one of the blocks.
session.apply([{ type: "replaceText", id: "who", from: 0, to: 3, expect: "Ana", text: "Cleo" }])

const stored = JSON.parse(JSON.stringify(proposal))
const { transaction, accepted, conflicts } = acceptNoteProposal(session.state, stored)
session.dispatch(transaction)
console.log("\naccepted", accepted, "conflicts", conflicts)
console.log(session.toMarkdown())
```

```text
We ship on Monday.

Bo owns the release.

Tell the team.

accepted [ 'h1', 'h3' ] conflicts [ { hunkId: 'h2', blockId: 'who', reason: 'text-changed' } ]
We ship on Monday.

Cleo owns the release.

Tell the team.
```

The steps are `createNoteProposal`, `extendNoteProposal` (each operation becomes a hunk `h1`, `h2`, …), `appendNoteProposalText` for streamed text, `finishNoteProposal`. Then `checkNoteProposal` or `previewNoteProposal`, and `acceptNoteProposal` or `rejectNoteProposal`, for all hunks or for the ids that you name.

- **Pass the document that the assistant read,** not the newest one. It cannot change, so keep it in a variable. If people edit while the changes arrive, their blocks then become conflicts and are never overwritten. As long as the proposal stays in memory, it also remembers its first document, and a block that changed after that is a conflict for `update`, `replace`, `remove` and `move`. After JSON it no longer knows. When the assistant reads the note again, start a new proposal.
- **An edit in another block does not matter.** Each hunk remembers a fingerprint of the blocks that it read. Only a change there is a conflict. A `replaceText` also survives an edit in its own block when the expected text is still there exactly once. In a table, each cell is on its own: two people can change two cells. A change of the number of rows or columns, of the first cell of the row or of the first cell of the column is a conflict, because the cell could be another one now.
- **`needs`.** A hunk that changes, or stands next to, a block of an earlier hunk needs that hunk. Accept them together. To keep hunks independent, use `{ at: "end" }` or a block that no other hunk touches.
- **One accept is one undo step,** also with many hunks. The author and the operation ids `<proposal>/<hunk>` are in the transaction's meta `openNoteEditorOperation`.
- **With a strict ledger**, inspect `refused` as well as `conflicts` on accept. Each refusal has `hunkId` and the [strict result](#strict-operation-ids). That hunk stays pending, and a dependent one gets `needs-hunk`. Prerequisites already marked `accepted` in a proposal are still verified against the local strict ledger before dependent hunks can apply. Other hunks can still be accepted. Retries compare the saved operation, not a range shifted by a later edit. `acceptNoteProposal` does not carry a target `documentId` override: verify the destination note id in your app before accepting.
- **Cancel** with `finishNoteProposal(proposal, "cancelled")`. After that, nothing can be accepted.
- **Stream a list** as one open hunk for each item, each with `{ at: "end" }` or after the item before it. `appendNoteProposalText` adds only text, to the last block of the hunk.
- **Per-hunk provenance stays beside the proposal.** A new field inside `NoteProposal` or `NoteHunk` is refused. Use `bindNoteProvenance`, `readNoteProvenance`, `reviewNoteProposal`, and `relocateNoteHunk` below to track source versions per hunk without changing the proposal JSON.
- Streamed text can end in the middle of an emoji. `finishNoteProposal` refuses a half character.
- `createNoteFormatProposal` makes a proposal from a format plan: [AI formatting](../INTEGRATION.md#ai-formatting).

| Conflict `reason` | Meaning | What to do |
| --- | --- | --- |
| `block-missing` | The block was removed | Drop the hunk, relocate an `insert`/`move`, or propose again from the current note |
| `block-changed` | The block is different now, or for `replace`, `remove` and `move` a block below it | Propose again from the current note |
| `text-changed` | The expected text is not there, or is there more than once | Relocate a `replaceText` to an explicit range, or propose again from the current note |
| `needs-hunk` | An earlier hunk was not accepted (or failed strict verification) | With a strict ledger, check `refused` first; otherwise accept the hunks in `needs` too |

### Approve once

A person reads a proposal and approves it. Meanwhile the note changes. `applyApprovedNoteProposal` applies each approved hunk whose block is still the same, and says for each hunk what happened. Nobody has to approve the unchanged ones again. Pass the document that the person approved as `read`:

```js
import { applyApprovedNoteProposal, createNoteProposal, createNoteSession, extendNoteProposal, finishNoteProposal, noteBlocks } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession(["Water", "Weeds", "Tools", "Seeds", "Fence"].map(text => ({ id: text.toLowerCase(), type: "paragraph", content: text })))
const read = session.state.doc
const proposal = finishNoteProposal(extendNoteProposal(
  createNoteProposal({ id: "headings", author: { kind: "agent", id: "helper" } }), read,
  ["water", "weeds", "tools", "seeds", "fence"].map(id => ({ type: "update", id, blockType: "heading", props: { level: 2 } })),
))

// The person approves all five. Before that arrives, others edit the note.
session.apply([
  { type: "move", ids: ["weeds"], place: { at: "end" } },
  { type: "replaceText", id: "tools", from: 0, to: 0, expect: "", text: "Sharp " },
  { type: "insert", place: { at: "end" }, blocks: [{ id: "copy", type: "paragraph", content: "Seeds" }] },
  { type: "remove", ids: ["seeds", "fence"] },
])

const { transaction, outcomes } = applyApprovedNoteProposal(session.state, read, proposal)
if (transaction) session.dispatch(transaction)
for (const { blockId, outcome } of outcomes) console.log(blockId, outcome)
console.log(noteBlocks(session.state.doc).map(block => `${block.id}: ${block.type}`).join(", "))
```

```text
water applied
weeds moved
tools changed
seeds deleted
fence deleted
water: heading, tools: paragraph, weeds: heading, copy: paragraph
```

| `outcome` | Applied | Meaning |
| --- | --- | --- |
| `applied` | Yes | The block has the same id, type, text, formatting and place |
| `moved` | Yes, in the new place | Only the place is different: another parent, or another order among its old neighbours. An insert or a delete near it is not a move. After a swap of two neighbours, one of them has this label |
| `changed` | No | The id is ambiguous, the ledger lost the evidence, or the type, text, style or a property differs. For `replace`, `remove` and `move` a block below it counts too, because the hunk would lose that edit. Also a hunk that needs one that was not applied: see `conflicts` |
| `duplicate` | No | The ledger or returned proposal records the same hunk id and payload. Equal content alone cannot prove this |
| `deleted` | No | The block, or the block that gives an `insert` its place, is gone |

- Hunk ids must be unique across the entire proposal. A repeated id raises `invalid-proposal` before selection.
- Approval checks insertion and move anchors against the original note with earlier approvals included. A whole-table change checks every cell. A single-cell edit checks the cell, its row and column labels, and the table dimensions. Keep the returned proposal across calls. The default ledger keeps payloads as digests in memory only. Missing or empty fingerprints cannot authorize a change. A strict ledger refusal reports `changed` with the specific reason in `refused`.
- Older versions saved some insertion proposals with an empty base fingerprint (for example, `base: { a: "" }`) and some moves with an empty anchor fingerprint. These are refused with `block-changed` even by `acceptNoteProposal` on an unchanged note. Recreate them from the original note.
- All applied hunks are one undo step. It takes back nothing else.
- The result also has everything that `acceptNoteProposal` returns. The difference: `acceptNoteProposal` finds the words of a `replaceText` again in a paragraph that was edited, and this function does not.
- To leave out hunks with an old source, pass the ids that `reviewNoteProposal` calls `valid` as the last argument.

### Per-hunk provenance and relocation

Keep per-hunk source versions in a companion `NoteProvenance` JSON object beside the proposal. `NoteProposal` stays unchanged and strict. `reviewNoteProposal` is strictly read-only: it checks both source versions and document conflicts for every hunk, including transitive `needs` dependencies.

```js
import {
  acceptNoteProposal, bindNoteProvenance, createNoteProposal, createNoteSession, extendNoteProposal,
  finishNoteProposal, readNoteProvenance, relocateNoteHunk, reviewNoteProposal,
} from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([
  { id: "p1", type: "paragraph", content: "Check pressure every 5 seconds." },
  { id: "p2", type: "paragraph", content: "Record temperature every 5 seconds." },
])
const read = session.state.doc

let proposal = createNoteProposal({
  id: "rev-2",
  author: { kind: "agent", id: "writer" },
  sources: [{ id: "s1", title: "Pump spec" }, { id: "s2", title: "Sensor spec" }],
})
proposal = finishNoteProposal(extendNoteProposal(proposal, read, [
  { type: "insert", place: { after: "p1" }, blocks: [{ type: "paragraph", content: "Calibrate at 25 C." }] },
  { type: "insert", place: { after: "rev-2/h1/0" }, blocks: [{ type: "paragraph", content: "Log calibration." }] },
  { type: "replaceText", id: "p1", from: 21, to: 30, expect: "5 seconds", text: "2 seconds" },
]))

const provenance = readNoteProvenance(proposal, JSON.parse(JSON.stringify(bindNoteProvenance(proposal, [
  { hunkId: "h1", sourceId: "s1", sourceVersion: "v1" },
  { hunkId: "h2", sourceId: "s2", sourceVersion: "v1" },
  { hunkId: "h3", sourceId: "s2", sourceVersion: "v1" },
]))))

const review = reviewNoteProposal(session.state.doc, proposal, provenance, [
  { id: "s1", version: "v2" },
  { id: "s2", version: "v1" },
])
console.log(review.map(({ hunkId, source, through }) => [hunkId, source, through]))

session.apply([{ type: "replaceText", id: "p1", from: 21, to: 30, expect: "5 seconds", text: "9 seconds" }])
const moved = relocateNoteHunk(session.state.doc, proposal, "h3", { id: "p2", from: 25, to: 34 })
console.log(moved.status, moved.hunkId)
if (moved.status === "relocated") {
  const { transaction, accepted } = acceptNoteProposal(session.state, moved.proposal, ["h3"])
  if (transaction) session.dispatch(transaction)
  console.log("accepted", accepted)
}
```

```text
[
  [ 'h1', 'source-changed', [] ],
  [ 'h2', 'dependency-affected', [ 'h1' ] ],
  [ 'h3', 'valid', [] ]
]
relocated h3
accepted [ 'h3' ]
```

Status precedence in `NoteHunkReview["source"]` is `source-changed` > `unknown` > `dependency-affected` > `valid`. Every row also exposes `changedSources`, `missingSources`, `through` (needed hunks driving the status across any cycle-safe `needs` chain), owned `entries`, and `conflict`.

| `source` | Meaning |
| --- | --- |
| `source-changed` | At least one source bound to this hunk now has a different version |
| `unknown` | Provenance is `null`, this hunk has no entry, a source is missing from `sources`, or a needed hunk is `unknown`. Missing proof is never guessed |
| `dependency-affected` | This hunk's own sources match, but a hunk it needs directly or transitively is `source-changed` |
| `valid` | Every bound source on this hunk and on every needed hunk still matches |

`acceptNoteProposal` does not check sources automatically: choose which hunk ids to accept from `reviewNoteProposal`, or skip hunks with `rejectNoteProposal`. `reviewNoteProposal` rejects conflicting versions for the same source id in `sources` with `invalid-proposal`.

`relocateNoteHunk(doc, proposal, hunkId, place)` moves one pending hunk of a ready proposal to an explicit target chosen by the caller (for example from `findNoteText`), preserving the hunk id, list order, and derived block ids so downstream `needs` stay valid. It never searches or guesses among duplicate sentences, and it refuses `replace`, `update`, and `remove` rather than overwriting user edits silently.

| Relocation `reason` | Meaning |
| --- | --- |
| `proposal-open` | The proposal is still `streaming` or the hunk is still `open` |
| `hunk-closed` | The hunk is already `accepted` or `rejected` |
| `not-relocatable` | The hunk is `replace`, `update`, or `remove` |
| `block-missing` | The target block, anchor, or moved block is not in the document |
| `text-changed` | `expect` does not match at `[from, to]`, or a moved block changed since the proposal read it |
| `invalid-place` | Wrong target shape, bad table cell, grapheme split, or move into itself |

### Proposals in the editor

The functions take the state of the open editor. Install the ledger with the saved ids, so that a repeated accept changes nothing, also after a reload. Wait while an input method composes a word:

```tsx
import { useRef, useState } from "react"
import { createExtension, type BlockNoteEditor, type PartialBlock } from "@blocknote/core"
import { NoteEditor } from "@phil8-li/open-note-editor"
import { acceptNoteProposal, createNoteOperationLedger, appliedNoteOperations, type NoteHunkConflict, type NoteProposal } from "@phil8-li/open-note-editor/engine"

export type SavedNote = { blocks: PartialBlock[]; applied: string[] }

/** Render it with `key={noteId}`: the ids belong to one note. */
export function ReviewedNote({ noteId, saved, onSave, proposal }: {
  noteId: string
  saved: SavedNote
  onSave: (note: SavedNote) => void
  proposal: NoteProposal
}) {
  const editor = useRef<BlockNoteEditor<any, any, any>>(null)
  const [extensions] = useState(() => [createExtension({ key: "ledger", prosemirrorPlugins: [createNoteOperationLedger({ applied: saved.applied })] })])
  const [conflicts, setConflicts] = useState<NoteHunkConflict[]>([])

  const accept = () => {
    const view = editor.current!.prosemirrorView
    if (view.composing) return
    const result = acceptNoteProposal(view.state, proposal)
    if (result.transaction) view.dispatch(result.transaction)
    setConflicts(result.conflicts)
  }

  return (
    <>
      <button type="button" onClick={accept}>Accept the changes</button>
      {conflicts.length > 0 && <p role="alert">{conflicts.length} changes no longer fit.</p>}
      <NoteEditor
        noteId={noteId}
        initialBlocks={saved.blocks}
        editorRef={editor}
        extensions={extensions}
        onChange={({ blocks }) => onSave({ blocks, applied: appliedNoteOperations(editor.current!.prosemirrorView.state) })}
      />
    </>
  )
}
```

The package has no buttons between the blocks for single hunks. Show the preview in your own interface.

## Content that this version does not know

Any JSON array of blocks opens. A block, inline item, style or property that the schema does not know is kept, and `noteBlocks` returns it as it was. `openNote` reports what it found:

```js
import { noteBlocks, openNote } from "@phil8-li/open-note-editor/engine"

const chart = { id: "c", type: "chart", props: { series: [1, 2, 3] }, content: "Sales", dueDate: "2030-01-01" }
const { doc, report } = openNote([chart, { id: "p", type: "paragraph", props: { owner: "ops" }, content: "Hi" }])

console.log(report.unknownBlockIds, report.preservedPropBlockIds)
console.log(noteBlocks(doc)[0])
```

```text
[ 'c' ] [ 'p' ]
{
  id: 'c',
  type: 'chart',
  props: { series: [ 1, 2, 3 ] },
  content: 'Sales',
  dueDate: '2030-01-01',
  children: []
}
```

The reader adds only defaults: missing ids, `children: []` and the default properties of known blocks. In the editor such a block shows as "Unsupported block: chart. It is kept as saved." and can be moved or removed, but not edited. In Markdown it is a comment.

## Versions and migrations

The package has schema version 1 and no migration. When your app changes the meaning of its blocks, give your notes your own version numbers. A migration has two directions, so that an older release of your app can read the note again:

```js
import { migrateNote, NOTE_FORMAT, openNote } from "@phil8-li/open-note-editor/engine"

const rename = (from, to) => blocks => blocks.map(block => block.type === from ? { ...block, type: to } : block)
const migrations = [{ from: 1, up: rename("todo", "checkListItem"), down: rename("checkListItem", "todo") }]
const saved = { format: NOTE_FORMAT, schemaVersion: 1, blocks: [{ id: "t", type: "todo", content: "Pack" }] }

console.log(openNote(saved, { schemaVersion: 2, migrations }).report.migrated)

const next = migrateNote(saved, 2, migrations)
console.log(next.blocks[0].type, migrateNote(next, 1, migrations).blocks[0].type)
console.log(openNote(next).report.newerThanReader)
```

```text
[ 1, 2 ]
checkListItem todo
true
```

Nothing is migrated without your call. A note with a higher version than the reader opens too: unknown content is kept, `newerThanReader` is true, and `toFile()` keeps the higher number.

## Search and positions

```js
import { createNoteAnchor, createNoteSession, findNoteText, mapNoteAnchor, resolveNoteAnchor } from "@phil8-li/open-note-editor/engine"

const session = createNoteSession([{ id: "a", type: "paragraph", content: "One two two" }, { id: "b", type: "paragraph", content: "End" }])
const hits = findNoteText(session.state.doc, "TWO")
console.log(hits.map(({ blockId, from, to }) => [blockId, from, to]))

let anchor = createNoteAnchor(session.state.doc, hits[1].pos)
const { transaction } = session.apply([{ type: "move", ids: ["a"], place: { at: "end" } }, { type: "replaceText", id: "a", from: 0, to: 3, expect: "One", text: "Twenty" }])
anchor = mapNoteAnchor(anchor, transaction)
const position = resolveNoteAnchor(session.state.doc, anchor)
console.log(anchor.offset, session.state.doc.textBetween(position, position + 3))
```

```text
[ [ 'a', 4, 7 ], [ 'a', 8, 11 ] ]
11 two
```

`findNoteText` reads the whole document, also the blocks that a long note does not have in the page. It ignores case unless `caseSensitive` is true, and returns up to 10,000 hits. In a table, a hit also has `cell`, `from` and `to` count in that cell, and `pos` is the exact document position.

An anchor is a block id and an offset. It is JSON, so you can store it or send it as a cursor. Map it through each transaction, also through those of sync: it stays at its letter when edits of others arrive before unsent text, and it moves with its block. When someone divides the line or joins it to another one, it goes with its text into the other block. After its text and its block are removed, `valid` stays false.

## Markdown

`noteToMarkdown(blocks)` writes CommonMark with GFM tables and to-dos. Underline is `<u>`, a line break in a cell is `<br>`, a divider is `---`. Colors, alignment and ids are lost. The editor's own `snapshot.markdown` comes from BlockNote and is a little different, for example `*` for bullets.

## All functions

| Function | Returns |
| --- | --- |
| `createNoteSession(input?, options?)` | A session. Options: `migrations`, `schemaVersion`, `onListenerError`, `strict`. An error in a listener does not stop the change. Without `onListenerError` it is thrown afterwards, as an uncaught error |
| `openNote(input, options?)` | `{ doc, report }`. Options: `migrations`, `schemaVersion`, `newId` |
| `noteBlocks(doc)` | The blocks. Unchanged blocks are the same objects as before, so do not change them |
| `migrateNote(file, to, migrations)` | A new `NoteFile` |
| `noteToMarkdown(blocks)` | Text |
| `findNoteText(doc, query, options?)` | `{ blockId, from, to, pos, cell? }[]`. Options: `limit`, `caseSensitive` |
| `applyNoteOperations(state, operations, options?)` | A transaction only if applied. Options: `operationId`, `author`, `newId`, `strict` |
| `createNoteOperationLedger(options?)` | A ProseMirror plugin. Options: `limit`, `applied`, `strict`, `record` |
| `noteOperationLedgerRecord(state)` | A copy of the strict ledger for storage, or null |
| `appliedNoteOperations(state)` | The ids that the plugin remembers, to save them with the note |
| `createNoteProposal`, `extendNoteProposal`, `appendNoteProposalText`, `finishNoteProposal`, `rejectNoteProposal`, `createNoteFormatProposal` | A new proposal. The old one does not change |
| `checkNoteProposal(doc, proposal)` | Conflicts |
| `previewNoteProposal(state, proposal, hunkIds?)` | `{ doc, conflicts }` |
| `acceptNoteProposal(state, proposal, hunkIds?)` | `{ transaction, proposal, accepted, conflicts, refused? }`. `transaction` is null when nothing is left to do |
| `applyApprovedNoteProposal(state, read, proposal, hunkIds?)` | The same, and `outcomes`: `{ hunkId, blockId, outcome }` for each hunk |
| `bindNoteProvenance(proposal, entries)`, `readNoteProvenance(proposal, json)` | A validated, owned companion `NoteProvenance` record without changing the proposal JSON |
| `reviewNoteProposal(doc, proposal, provenance, sources)` | Read-only `NoteHunkReview[]` with source status, transitive `through` dependencies, owned `entries`, and document `conflict` |
| `relocateNoteHunk(doc, proposal, hunkId, place)` | `{ status: "relocated", hunkId, proposal, needs }` or `{ status: "refused", hunkId, reason }` |
| `createNoteAnchor(doc, pos, side?)`, `mapNoteAnchor(anchor, transaction)`, `resolveNoteAnchor(doc, anchor)` | An anchor or null; an anchor; a position or null |
| `createDeleteBlocksTransaction`, `createDuplicateBlocksTransaction`, `createBlockAlignmentTransaction` | The commands of the block menu, as transactions on any state |
| `getNoteBlockSchema()` | The BlockNote schema of the notes |

Constants: `NOTE_FORMAT`, `NOTE_SCHEMA_VERSION`. Errors: `NoteDocumentError`, `NoteOperationError`, `NoteProposalError`, with the codes and limits in [LIMITS.md](LIMITS.md). The types are in [EXPORTS.md](EXPORTS.md).
