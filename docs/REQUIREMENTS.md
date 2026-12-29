# Requirements

What the package must do, and the check for each. The goals that are not met are marked.

| Requirement | Check |
| --- | --- |
| A format never changes a word of the text | `test/auto-format.test.mjs`, `test/note-commits.test.mjs` |
| 10,000 random operations lose no text, and each is undone in one step | `test/engine-operations.test.mjs`, `test/block-actions.test.mjs` |
| Unknown content survives open, edit and save | `test/engine-document.test.mjs`, `test/browser/editor.test.mjs` |
| 1,000 repeated deliveries of one commit insert it once | `test/engine-operations.test.mjs`, `test/note-commits.test.mjs` |
| An accepted part of a proposal changes nothing else | `test/engine-proposals.test.mjs` |
| An approval stays valid for each block that did not change, and never reaches a copy | `test/approved-edits.test.mjs` |
| 1,000 rounds with offline edits, lost answers and restarts end with the same note, or name the lost text | `test/sync.test.mjs` |
| Notes and names of the version before keep working | `test/compatibility.test.mjs` |
| A long note opens and can be edited at 100,000 blocks | Measured: [PERFORMANCE.md](PERFORMANCE.md) |
| An edit at 10,000 blocks takes at most 8 ms without a page, and 50 ms to the screen, p95 | Measured: 1.6 ms and 15 ms |
| The editor works without a model, voice and sync | `test/package-entrypoints.test.mjs`, the first sample of the README |
| A table with merged cells fits a narrow panel, and undo brings it back | `test/table-layout.test.mjs` |
| `./engine` at most 15 kB, `./sync` at most 6 kB | **Not met:** 28.4 and 19.3 kB |
| Works on phones, with input methods and with a screen reader | **Not checked** on real devices |

The app keeps the permission, storage, consent and model choice: [INTEGRATION.md](../INTEGRATION.md#what-your-app-owns).
