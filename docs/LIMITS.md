# Limits and errors

What the package bounds, what it does not promise, and what your app does for each error.

## Known limits

**Selection toolbar**

A custom `boundary` limits the bar to the visible part of the pane. It does not change the compact controls on touch screens or small windows.

On coarse pointers and at window widths up to 560 px the compact controls stay in place. Narrow desktop panes keep the desktop actions and use icons for the block type and Format below 560 px of available space. A selection crossing a table or image cannot be converted to a list or another block type. The desktop Comment shortcut ignores a caret, AltGr, key repeats and text composition. The callback receives no stored range. Capture the selection before moving focus and map it across later edits. Colors shows only the text and highlight styles supported by an editable schema. Clear formatting removes the toolbar’s inline styles and preserves links, host marks and block structure.

**Protected blocks on the phone**

- [Block protection](NATIVE-IOS.md#protected-blocks) applies to local edits and follows block ids, including temporary ids for the current file. The host chooses ids again when a file opens. Protection is never serialized. Check permissions separately when saving.
- A forbidden operation throws `NoteOperationError` with code `protected-block`. The whole batch fails before the ledger, revision or undo history changes. A protected subtree cannot be moved, including by moving an ancestor. Siblings may be inserted or removed beside it, so its numeric index can change.
- A replacement of an ancestor must keep its id and complete child list intact. A split or join that would rewrite that list is refused. Changing the policy or adding a protected root clears both history stacks.

**Folders and cards**

[Library moves](API.md#folders-and-note-cards) work only within one mounted `NoteLibrary`. The next move replaces the current animation, not a save already started. External drags are ignored. A folder shows at most three sheets. Keep the note in the source list until the save succeeds: stopping a flight cannot undo an update made by the host.

**Phone editor selection**

[Panel bookmarks](NATIVE-IOS.md) expire when the editor changes binding, session or revision. Restoration also requires editable, settled input and unambiguous block positions at character boundaries. After an approved edit, supply its new target and revision explicitly. A failed restore returns `false`.

**Long notes**

- Above 2,000 top-level blocks, the browser's own search and a screen reader's browse mode see only the blocks in the page: about one and a half screens on each side of the view, and the blocks near the caret. `findNoteText` reads the whole note. `windowing="off"` puts every block into the page, and is slow in long notes.
- Above 2,000 rows in one table, the editor keeps cells near the viewport, both ends of the selection and the focused row. Each omitted row leaves an empty `tr`. Browser search and screen readers see only mounted content; `windowing="off"` mounts every cell. A copied rectangular cell selection includes the intervening rows, even when hidden. Use a cell selection for sharing across applications: BlockNote can provide only its own HTML format for a text selection across cells, even without windowing.
- Overlapping rowspans form a group. If they connect the entire table, mounting any row mounts all of it. Even a single rowspan near the top makes ProseMirror's table map check prior rows for each later row, which can take quadratic time. Other nested blocks still mount with their parent. The document and the table grid are always complete in memory. [Measurements for unmerged cells](PERFORMANCE.md#large-tables)
- For printing, tables with at most 10,000 rows inside mounted blocks expand in full once input has settled. To print larger tables, open with `windowing="off"`.
- To paste 5,000 paragraphs takes about 3 seconds on the development machine.

**Sync**

- **One person replaces or moves a block, and another one changes the same words in it.** One version stays in the note, and the other one comes back as a conflict. The two are never mixed inside a word.
- **Two people type in one word** without a move or a replaced block: the letters of both are there, as in other editors with shared typing. Two people who change `1000` to `2000` and to `1500` letter by letter get `2500`, and no conflict. For a value that must stay whole, use `replace` or let your app lock it.
- **An undo is only for the own edits.** It follows a block that another person moved. When that person moved several blocks at once, or a block out of the only place in its group, the undo can do nothing, or it brings the older block back as a second one with a new id. `undo` still answers true then.
- When two people move the same text to different places, for example with a join and a move, one copy stays, except in 2 of 40,000 random rounds with lost answers and 1 of 40,000 with a restart too, and in 2 of 70,000 with lost answers and only typing, moves, splits and joins. A text of five letters or less can stay twice. So can a text that a program copied out of other blocks into the block that it replaced: in 9 of 110,000 random rounds.
- **An undo or a redo can still take a text with it that it should keep, without a conflict.** After an undo of a block that a program replaced, with a copy of the text of other blocks in it: in 5 of 100,000 random rounds with many undos. In four of them one redo brings the text back, in the fifth the undo of the move before it. After a redo of a move, in a note with tables and images: in 1 of 100,000 rounds. One undo brings it back. The other mixes of edits, with at least 30,000 rounds each, lost none.
- When two people move blocks into each other, one of the moves is dropped and reported.
- Large text rebases share intermediate snapshots, but structural edits can still copy the full list of blocks and require whole-note checks. Before indexing, 10,000 unsent edits in 10,000 different blocks took several seconds and more than 1 GB of memory. For phones, set `limits.pendingSteps` lower.
- One change of more than 500 steps, for example a program that moves hundreds of blocks in one transaction, needs several batches. When another person edits a moved block between two of them, that text can be lost for a moment or for good.
- One pasted text is one step. A server with a smaller limit for a request refuses it each time.
- A full queue does not stop the person from writing. It warns, and new edits are then not saved on the device.
- One open editor for each storage key. Two tabs are not coordinated.

**Operation ids.** Without `createNoteOperationLedger()`, the note itself is the only memory. After the person removed or undid all blocks of a commit, the same id inserts them again. The list of ids is lost at a reload and at a change of `noteId` in one editor, unless you save it: [how](ENGINE.md#commit-once).

**Strict operation ids.** Save blocks, ids and `operationLedger` together. The ledger stores ids and 128-bit digests, not operation bodies. It detects accidental reuse, not tampering. At the first eviction it allocates a fixed 32 KiB Bloom filter (four bits per id, about 44 kB as base64). An evicted id stays a possible match; as evictions accumulate, the measured false-positive rate for new ids rises (about 2% at 30,000 evictions, 9% at 50,000, 36% at 100,000, and 82% at 200,000). Check the note before issuing a new id; for a proposal hunk refused as `ledger-evicted`, create a new proposal because hunk operation ids are derived from the proposal id. Hashing a near-maximum commit (~990,000 JSON characters) runs synchronously and takes about 53 ms in strict mode versus ~3.4 ms in legacy mode. An id forgotten before strict mode has no such protection: a surviving generated block gives `no-evidence`, but with no such block the operation can apply again.

- `acceptNoteProposal` checks the local strict ledger but takes no target `documentId` override: a proposal created for note A can be accepted on strict note B with `refused: []` unless your app verifies the destination note id.
- `./sync` stores ids only, not digests or the filter. Reloading just that record leaves `legacy-id-only` for remembered ids. A second device may see a generated block (`no-evidence`) or no evidence at all for a move or text edit, which can run again. Let one device or the server accept proposals.
- Voice and transcript builders in `./core` still check ids only and record no digest. A strict operation with such a remembered id returns `unknown / legacy-id-only`, and a `./core` voice builder can apply an evicted id again on a strict ledger if its blocks were removed.

**Files.** The package stores no file. `uploadFile` gives a pasted, dropped or picked file to your app, and the note keeps only its address. There is no text recognition: [how recognized text comes in](../INTEGRATION.md#an-agents-path-to-a-note).

**Tables.** An operation can change the text of one cell. For a row, a column or a merge it must replace the table, and then an edit of another person in any cell is a conflict.

**Proposals and provenance.** Repeated hunk ids invalidate a proposal. Approvals require a fingerprint for every referenced block, including insertion anchors. Recreate older proposals with empty anchor fingerprints from the original note. `NoteProposal` JSON stays strict and stores sources at the proposal level. Keep per-hunk source versions beside it as a companion `NoteProvenance` record via `bindNoteProvenance` and `readNoteProvenance`. Missing provenance (`null`), omitted hunk entries, or missing current source versions stay `unknown` and are never guessed. `acceptNoteProposal` does not check provenance automatically; filter candidates using `reviewNoteProposal`. `relocateNoteHunk` requires an explicit target, never guesses among duplicate sentences, and refuses `replace`, `update`, and `remove` hunks. Partial-undo reconciliation of repeated edits on a single table label checks at most four candidate histories per label; greater ambiguity conservatively conflicts without writing.

**Voice.** A recording that waits for a second try is only in memory.

**Access.** `editable={false}`, a valid operation and a valid batch are no permission.

**iOS.** `NotesUI` edits text, lists, headings and table cells. It has no sync client, and shows images as cards: [what is not supported](../ios/README.md#not-supported). Its operation errors have the codes of the engine below.

### Comments

- [Version 1 ranges](COMMENTS.md#versioned-storage-format) require exact offsets, quote, unique block ids and an endpoint fingerprint. Save range updates with the note. Missing or detached blocks disable Replace, as do changed ranges. Local undo history ends at unmount. Without a saved detachment, identical text under a reused id is indistinguishable on reload. If a deletion and an identical block with the same id arrive in one sync transaction, they look like a move: the comment stays (also when only the block type differs while inline content and marks stay identical), and the next save clears a detachment that another peer stored. A host with its own loop can apply each batch separately with `receiveNoteBatches(state, [batch])`, which keeps the deletion visible when the two edits are in different batches. A format that splits a block or changes its words can still mark live comments changed. With sync, undoing a deletion that crossed a quote edge after a concurrent remote edit in the same block can leave the comment marked changed even though the words returned; it never attaches to the wrong text.
- The host bounds thread, entry and saved draft lists. Tests cover 500 highlights in 10,000 blocks, 100 card positions and 4,000-character bodies. The picker shows the first 20 matches. Enter submits a nonblank draft, Shift+Enter inserts a line, and composition does neither. A rejected action or a false replacement result offers a retry.
- Drafts last for the lifetime of the controller by default. Use a host store per note for note switches and reserve the id `"new"` for the single unfinished selection comment. Closing preserves text. Discard or a successful send clears it.
- Use a host list for detached threads on narrow screens. The host supplies a sheet if desired. The package has no comment storage, notification delivery or assistant service.

## Bounds

| What | Bound | Then |
| --- | ---: | --- |
| Operations in one call, hunks in one proposal, sources in one proposal | 1,000 | `too-large` |
| Blocks inserted by one call or proposal | 2,000 | `too-large` |
| JSON characters of one call or proposal | 1,000,000 | `too-large` |
| Provenance entries or `reviewNoteProposal` source items | 5,000 | `too-large` |
| JSON characters of one provenance record | 1,000,000 | `too-large` |
| Block id / operation id / proposal id / source version | 200 / 180 / 160 / 200 characters | `invalid-operation`, `invalid-proposal` |
| Strict document id | 1 to 200 characters | `invalid-operation` |
| Remembered operation ids | 10,000 by default (`limit`); max 100,000 imported entries, 512 characters per imported id | The oldest is forgotten; strict mode keeps a possible match in 32 KiB |
| Hits of `findNoteText` | 10,000 (`limit`) | It stops |
| One format | 300 blocks, 60,000 characters, 600 segments, 200,000 characters of answer | A sentence for the person |
| Table columns | 50 | An error |
| Sync: unsent edits / their JSON characters | 10,000 / 8,000,000 (`limits`) | `outbox-full` |
| Sync: steps in one batch | 500 (`limits.batchSteps`) | The rest goes in the next batch |
| Sync: open conflicts | 1,000 (`limits.conflicts`) | `outbox-full` |
| Sync: new blocks that an undo of the same person can remove | The newest 10,000 before the last change, and those of the last change | An undo leaves the older ones in the note |
| Each value in `limits` | A number of 1 or more. Any other value, also `0` and `Infinity`, keeps the default | |
| Live speech window | 20 s (`interimWindowMs`) | A new window starts |
| Wait for the microphone / for the end of a composed word | 30 s | An error, and nothing changed |

## Errors of the engine

Each error has a `code`, and a message with the cause. No message contains note text.

`NoteDocumentError`, from `openNote`, `migrateNote` and `createNoteSession`:

| Code | Cause | Your app |
| --- | --- | --- |
| `invalid-note` | Not an array of blocks and not a `NoteFile`, a wrong version number, or an invalid strict ledger | Load the note again. If it stays, the stored record is broken: keep it, and open a backup. |
| `migration-missing` | No migration for one version step | Add the migration, or update the app |
| `migration-failed` | Your `up` or `down` threw, or returned no array. `cause` has the error | Fix the function. The stored note did not change. |

`NoteOperationError`, from operations. `index` is the operation, `blockId` the block. Nothing was changed:

| Code | Cause | Your app |
| --- | --- | --- |
| `invalid-operation` | A wrong field, place, id or author, a second block with the same id, a move into itself, or a strict ledger refusal on a legacy call | Fix the caller. Do not repeat the same call. |
| `block-missing` | The block, or the place, is gone | Read the note again, then decide |
| `text-changed` | `expect` is not the text at `from` to `to` | Read the block again and compute the range new |
| `grapheme-split` | `from` or `to` is inside an emoji or a combined character | Move the offset to the border of the character |
| `too-large` | A bound of the table above | Send several smaller calls |
| `schema-rejected` | A block type or an inline item that does not exist, a property with a wrong value, a table cell that is not there, or a type that cannot hold this content | Choose another type or value: [all types](ENGINE.md#blocks-for-insert-and-replace) |

`NoteProposalError`, from proposals and provenance (no quote or note text in messages):

| Code | Cause | Your app |
| --- | --- | --- |
| `invalid-proposal` | Broken JSON, a wrong field, conflicting source versions, half of an emoji at the end of a stream, or duplicate hunk ids | Drop the proposal or provenance and ask again |
| `proposal-closed` | It is cancelled or ready, or the hunk is still open (also when relocating a cancelled proposal) | Call `finishNoteProposal` before accept or relocate. Make a new proposal for new changes. |
| `hunk-missing` | No hunk has this id | Read the ids from `proposal.hunks` |
| `too-large` | A bound of the table above | Make several proposals or trim provenance entries |

A conflict is no error. It is in the result: [reasons](ENGINE.md#proposals).

## Sync errors

`status().error` is a `NoteSyncError`. The edits stay in the editor and in the storage.

| Code | Phase | Cause | Your app |
| --- | --- | --- | --- |
| `transport-failed` | `offline` | No network, or an answer that is not in the right form | Nothing for a lost network: it tries again, first after about a second, later after up to 30. If it stays, check your transport. |
| `storage-failed` | any | This device could not save. The next edit tries again. | Tell the person that edits are not saved here. Free some space. |
| `storage-failed` | `blocked` | The storage has unsent edits that nobody loaded, or a broken record | Open the note with `loadNoteSync` and its `pending` steps. If the record is broken, load the note from the server. Nothing was deleted. |
| `version-gap` | `blocked` | The server no longer has the edits that this device needs, or another note is in the editor | Copy the unsent text if there is any, load the note again, mount a new editor |
| `invalid-batch` | `blocked` | The server refused an edit, two devices use one `clientId`, or a plugin filters received edits | The same, and find the cause: it is an error in the setup or two versions of the schema |
| `outbox-full` | `blocked` | Too many unsent edits, or too many open conflicts | Go online, or let the person decide the conflicts. Edits go on, but are not saved. |

After the cause is gone, call `flush()`. `notify()` does not end `blocked`.

## Voice errors

From `onError` of a provider, and in `useVoiceNote().error`:

| Code | Cause | Your app |
| --- | --- | --- |
| `permission-denied` | The microphone is not allowed, or the question had no answer | Show how to allow it |
| `no-microphone` | None, or another program uses it | Connect one, or close the other program |
| `unsupported` | This browser cannot record or recognize speech | Let the person type |
| `server-unreachable` | The speech server does not answer | With `retry: "upload"`, the recording is in `audio`. Start the server, then call `resume()`. |
| `transcription-failed` | The server or the recognizer failed | The same when `retry` is set. Else the words so far are in the draft. |
| `format-failed` | The transcript could not be formatted | The raw text is there. Transform again, or insert the raw text. |
| `anchor-stale` | The block where the recording started was removed | Call `reanchor()`, then insert. The draft is kept. |
| `insert-failed` | The insert was refused, for example by a plugin | The draft is kept. Try again. |

`LocalVoiceServerError` has `server-unreachable` or `transcription-failed`, and `loading: true` while the models load. `VoiceAnchorStaleError` has the code `anchor-stale`.

## Local headings

The preview scans eligible sources once. It skips non-paragraphs and multi-line labels. Trimming uses the ECMAScript `String.prototype.trim` whitespace and line terminator set in both TypeScript and Swift (including `U+FEFF`, excluding `U+0085` and `U+200B`), and checks the final UTF-16 code unit without canonical equivalence or grapheme clustering. A trimmed label ending in `:` or `：` can have up to 64 UTF-16 units. Other labels need at most 32 trimmed UTF-16 units, no final sentence punctuation, and a following source whose raw UTF-16 length is strictly greater than twice the trimmed label length. Missing or duplicate IDs produce no suggestions. Apply sparse plans with `createScopedNoteFormatTransaction` (not padded to a whole-note plan, which cannot represent existing level-1 headings) and apply the usual format limits before committing a batch. Source extraction (`noteFormatSources` vs Swift `NoteFormatEngine.sources`) retains its existing blank-block filter behavior for `U+0085` and `U+FEFF`.

## Format errors

The format functions throw a normal `Error` whose message is a sentence for the person. The editor shows it. The note did not change.

| Message | Meaning |
| --- | --- |
| "The note changed. Request a new format." | Every block to format changed or is gone since the request. Ask again. |
| "The format could not be checked. Try again. Your note has not changed." | The model changed words, left something out, or returned no valid JSON |
| "This note is too long to format at once. Format a shorter note." | More than 300 blocks or 60,000 characters. Format a selection. |
| "The format response is too large. Try again." | More than 200,000 characters |
| "Finish the current word, then format." | An input method composes a word |
