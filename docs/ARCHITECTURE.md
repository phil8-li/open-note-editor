# Architecture

## Three layers

```text
Your app: accounts, storage, permission, model calls, sync server
   │ blocks, NoteFile, plans, proposals, batches          ▲ snapshots, transactions, conflicts
   ▼                                                      │
┌ Interface  src/note-editor.tsx, src/voice-mode.tsx, menus, animations   .    ./react   ./toolbar ┐
│    mounts BlockNote, wires formats and voice, shows messages                                     │
├ Optional   src/sync.ts                                                      entry ./sync         ┤
│    a plugin with the unsent steps, the rebase, storage, the loop                                 │
├ Document   src/engine/*, src/block-actions.ts, src/transactions.ts, src/auto-format.ts           ┤
│    schema, open and save, operations, proposals, formats      entries ./engine and ./core        │
└ ProseMirror EditorState: the only copy of the document, the selection and the undo history ──────┘
```

Each layer imports only what is below it. The document layer imports no React and needs no page. Sync imports only ProseMirror. The interface works without sync, voice and a model.

## Who owns what

| Thing | Owner |
| --- | --- |
| The document and undo | One ProseMirror `EditorState`: in the mounted editor, or in a session |
| [Comments](COMMENTS.md) | The app owns people, threads, permissions and replies. A view plugin maps ranges and selection bookmarks. Decorations stay outside document content and history. |
| A proposal | Your app, as JSON. It is never inside the note |
| Which blocks are in the page | `src/block-window.ts`, in plugin state only |
| Unsent edits | The sync plugin, and its copy in your storage |
| The order of edits of several people | Your server |
| Voice records and drafts | `useVoiceNote` until your app saves them. A draft never touches the note before the insert |

## How data flows

**Open.** JSON blocks go through `freshNoteState` or `openNote` to `blockToNodeLossless`. A block that the schema cannot hold becomes a placeholder with its original JSON. A known block with an unknown property keeps it in `preservedProps`. `noteBlocks` turns both back.

**Change.** Every change is one ProseMirror transaction from a builder. The builder checks the input, changes a copy, and checks the changed ranges against the schema. The caller dispatches it. A builder that throws has changed nothing.

**Format.** Sources, your model, `readNoteFormatPlan`, then slices of the original nodes. The model's text is only compared, never inserted, except a new heading.

**Proposal.** Each hunk is an operation with a fingerprint of the blocks that it read. Accept checks these blocks again, on the current document, and puts all accepted hunks into one transaction. Optional per-hunk provenance stays in a companion JSON record beside the proposal so `NoteProposal` remains strict and compatible with older readers.

**Long note.** The document is complete. A node view gives each block outside the window one empty, hidden element, and the first one of a hidden run has the height of the run. The range follows the scroll position, both ends of the selection and the focused block. It does not move while an input method composes a word.

**Large tables.** Row views use the same principle, inside the ordinary table view. The column widths come from its `colgroup`. Overlapping rowspans stay together. The editor opens large tables in groups of independent rows so BlockNote need not build the entire grid for each cell.

**Sync.** The plugin knows the current view, and records each local step with its inverse. Received steps are applied by a rebase: undo the unsent steps, apply the received ones, apply the unsent ones again at mapped positions. During a large rebase, intermediate ProseMirror documents share immutable pages of 256 blocks. Each page's size indexes positions. The initial and final documents use ordinary fragments, and history still sees every step, snapshot and mirror. A run of typing is one step. Moved blocks get a three-way merge, because ProseMirror sees a move as a delete and an insert. A pass follows each text that both sides moved, and removes the second copy, but only when the text is somewhere else in the note. After all rules, `keepWords` checks the result without trust in them. It counts each word: what both sides have, plus what each one added, minus what each one removed, must be in the note or in a conflict. An image counts by its address. So a wrong rule can repeat a text or report it, but not lose it in silence. Before an undo runs, the plugin compares what it would remove with what its edit had inserted, and adds steps that keep the rest. An undo that would still lose a word of another person is taken back. A batch ends where a change ends, and a move goes with the edits of others that it takes along. Otherwise the others would see the note without that text for a moment, and take it for deleted. The storage has one commit point, the `head` value.

## Invariants

1. **No word is lost in silence.** An operation removes only what it names. Sync returns lost text as a conflict.
2. **Any array of blocks opens,** and saving returns every field.
3. **One commit is one undo step:** one call, one accept, one format, one voice insert.
4. **A model or a program has no unchecked way to write.** Everything goes through a builder that checks.
5. **A composed word is never interrupted:** no window move, no received edit, no format.
6. **The caret, both ends of the selection and the focused block are always in the page.**
7. **After a sync all devices have the document of the server.** An undo never removes words of another person. [Rare cases that still break this](LIMITS.md#known-limits)
8. **Internal state stays internal.** Window state is in no step, no undo and no saved note. `unknownBlock`, `unknownInline`, `preservedProps` and `preservedStyles` are never in `noteBlocks`, `onChange` or a file.
9. **The same operation id never applies twice** while the ledger or one of its blocks is there. In strict mode only a matching document and payload prove a duplicate. A conflict or missing proof changes nothing. **No block id is there twice** after a sync.
10. **No note text in an error or a log** of the engine and of sync.

## Decisions

| Decision | Why not the other way |
| --- | --- |
| One document model, ProseMirror | A second model needs a translation in both directions, and a state without a page opens 100,000 blocks in about a quarter of a second |
| Proposals outside the note | Marks inside the note would be saved, and older versions could not open them |
| A central order for sync | A CRDT adds a second document model and its own code. A list of high-level operations covers only a part of the edits: typing, paste and composed text have none |
| Hidden elements and one spacer for each run | A box with a height for each block was about three times slower to type in at 100,000 blocks. A canvas loses input methods and accessibility |
| The window starts at 2,000 blocks | Below that the browser's search and a screen reader work as usual, and typing is fast enough |
| A placeholder for unknown content | An error blocks the note, and dropping it loses data |

## Files

| Path | Content |
| --- | --- |
| `src/engine/` | `document.ts` open, save, migrate, find; `operations.ts` operations and the ledger; `digest.ts` canonical JSON, SHA-256 and eviction bits; `proposals.ts`; `provenance.ts` companion per-hunk provenance, read-only review and hunk relocation; `anchors.ts`; `markdown.ts`; `placeholders.ts` unknown content; `session.ts`; `errors.ts` |
| `src/sync.ts` | Plugin, rebase, server for tests, storage, loop |
| `src/block-actions.ts` | The schema, and delete, duplicate, align, move |
| `src/turn-into.ts` | Block and list conversion. Apart from `block-actions.ts`, so that `./engine` does not load it |
| `src/transactions.ts`, `src/auto-format.ts`, `src/operation-id.ts` | Format and voice builders, plan check, the rule for operation ids |
| `src/approved-format.ts` | A format plan on a note that changed: the engine decides for each block, and the native nodes keep comment marks |
| `src/block-window.ts`, `src/table-window.ts`, `src/window-schema.ts` | Which blocks and table rows are in the page, and list numbers |
| `src/comments.tsx` | Optional React entry and placement. `comment-extension.ts` tracks highlights, `comment-model.ts` handles ranges, mentions and layout, and `comment-card.tsx` and `comments.css` render threads. |
| `src/note-editor.tsx` | The complete editor. `note-state.ts` opens a note in it, `note-snapshot.ts` reads it |
| `src/use-voice-note.ts`, `src/voice-*.ts*`, `src/local-voice-provider.ts`, `src/external-voice-provider.ts` | Voice |
| `src/fast-justify.ts` | Line breaking, as decorations |
| `src/*-transition.ts`, `src/content-transform.ts` | Animations of a format. [What they must do](AUTO-FORMAT-MOTION.md) |
| `src/library.tsx` | Opt-in React previews; `folder-geometry.ts` projects the lip, `folder-flight.ts` draws one copy, `note-move.tsx` scopes gestures to a mounted library |
| `src/table-layout.ts`, `src/mobile-posture.ts` | Pure helpers for tables and phones |
| `server/` | Speech server in Python. [Guide](../server/README.md) |
