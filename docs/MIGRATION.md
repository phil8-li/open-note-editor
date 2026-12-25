# Upgrade, downgrade, rollback

From 0.2.0 to 0.3.0 and back. There are no tags: a version is a commit, and the README names the commit to install.

## Upgrade

1. Install the new commit.
2. Read "What behaves differently" below.
3. Run your app. No code must change, and no saved note is converted.

## What behaves differently

| Before | Now | If you need the old way |
| --- | --- | --- |
| A format removed color, highlight and alignment of a block | They stay | Reset them after the format |
| Any edit during a format request refused the whole format | Changed blocks keep the person's version, the others are formatted | `createNoteFormatTransaction` in `./core` still refuses |
| Every block was in the page | Above 2,000 top-level blocks, only those near the view. The browser's own search does not find the others | `windowing="off"` |
| An unknown block stopped the editor. An unknown property was lost at the next save | Both are kept. `onChange` can contain types that you did not expect | |
| `snapshot.blocks` was computed at once | It is computed when you read it, and is a new array for each snapshot | |
| "Revert to raw" replaced a voice block that the person had edited | The edited block stays, and the other version is added below it | Call `createVoiceReplaceBlocksTransaction` without `expected` |
| When the speech server failed at the end, the recording was lost | It waits for a second try, and the capture session stays open: `onEnd` comes after the retry or after `abort()` | Call `abort()` in `onError` |
| `onInterim(text, result)`: `result` was the whole recording | `result` is the last window of up to 20 seconds. `text` is still everything | |
| `useVoiceNote`: `onReplaceBlocks` returned ids or null | It can also return `{ blockIds, keptBlockIds }`, and gets a third argument with the expected text | Ids still work |
| A long note printed completely at any length | Up to 10,000 blocks | `windowing="off"` |
| `examples/collab-three-peers.mjs` lost offline words | It is built on `./sync` | |

**If you copied the old collaboration example,** replace it. A device with more than one offline edit lost words after it came back, without a message. [SYNC.md](SYNC.md) has the new way.

## Start to use the new parts

- **Voice and transcript builders:** add `{ operationId }` as the last argument, one id for each confirmed take. A repeated call then inserts nothing.
- **Notes changed by programs:** store `session.toFile()` in place of the plain blocks. `NoteEditor` takes `file.blocks`.
- **Format from a server:** use `createNoteFormatProposal`, so that an edit in another block does not refuse the result.

## Opt into strict operation ids

The default still checks only the id. To [check the payload and destination too](ENGINE.md#strict-operation-ids):

1. Give each note a permanent id and open its existing file with `createNoteSession(file, { strict: { documentId } })`. Keep `schemaVersion` as it is. Continue saving the whole `toFile()` result in one write.
2. Handle `conflict` and `unknown` before marking a job done. On an old file, even an exact retry of an id in `appliedOperations` returns `unknown` with `legacy-id-only`: the original operations cannot be inferred from the current note. Reconcile with the note and the job log, not an automatic retry. Check `refused` on proposal acceptance too.
3. Upgrade every writer. A session without `strict` preserves `operationLedger` as an extra field but adds new ids only to `appliedOperations`. Reopening with `strict` keeps the earlier digests and treats the added ids as `legacy-id-only`. It cannot reconstruct ids forgotten before the upgrade.

A strict reader rejects a malformed or newer ledger with `invalid-note`. Keep the original file. To read it without interpreting that field, leave out `strict`; do not overwrite it with a blocks-only save.

## Downgrade

0.2.0 opens every note that it can write itself, also after 0.3.0 saved it. Two things to know:

- A `NoteFile` is new. Give 0.2.0 only `file.blocks`. The list of applied operations is then unused, so a repeated commit can insert again.
- A block or inline item that 0.2.0 does not know stops its editor, and an unknown property is lost there. This was so before. Keep a copy of such notes before you go back.

The local copies of `./sync` cannot be read by 0.2.0. Before you go back, bring each device online until `status().phase` is `synced`, then delete its keys.

If you gave your notes your own schema versions, call `migrateNote(file, olderVersion, migrations)` with the newer app before you install the older one.

## Rollback without another version

| Part | Switch |
| --- | --- |
| Blocks left out of the page | `windowing="off"`, then mount the editor again |
| Operation ids | Leave `operationId` out |
| Engine, sync | Do not import them. The editor does not need them |
| Live words during a long recording | `interimWindowMs` with a large value sends longer windows |

## How this was tested

A test opens and saves a note of 0.2.0 and compares it byte for byte. Another compares all names of 0.2.0. Outside of this repository, 500 random notes went from 0.2.0 to 0.3.0 and back without a difference, and an editor with voice records was opened, edited and saved in the order 0.2.0, 0.3.0, 0.2.0, 0.3.0, with 300 and with 2,600 blocks.
