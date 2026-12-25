# Handoff for maintainers

Read [AGENTS.md](../AGENTS.md) for the rules and [ARCHITECTURE.md](ARCHITECTURE.md) for the design first. This page has the state of the work, the release steps and the places that break easily.

## State of 0.3.0

Works and is tested: the editor, the engine, proposals, sync with a server that you write, voice with a second try, long notes. [What was tested](COMPATIBILITY.md)

Open:

| Subject | State |
| --- | --- |
| Size of `./engine` and `./sync` | 28.4 and 19.3 kB. The goals were 15 and 6 |
| Opening small notes | 1 to 2 ms slower at 50 blocks, 5 to 9%. The largest part was the BlockNote schema, which each editor built again (3.3 ms); now all editors share it. The rest is the wider schema for unknown content and the window plugin |
| `engines.node` | Says `>=24`, although all tests pass on 22 |
| One very large block | A table with thousands of rows is always completely in the page |
| Checks by hand on a phone, in Safari or with a screen reader | None yet |

## Release

1. Set the version in `package.json` and `package-lock.json`, and in `scripts/entity.json` (`softwareVersion`, `updatedDate`). Add a section to `CHANGELOG.md`.
2. Run `npm run build` and `node scripts/export-index.mjs`. Commit `dist/` and `docs/EXPORTS.md` with the source.
3. If the number of tests changed, write it to `scripts/entity.json` (`jsTestFiles`, `jsTestCases`) and to `site/index.html`. Run `node scripts/aeo-gen.mjs`.
4. Run `npm run check` on Node.js 22, 24 and 26, then `npm run test:integration`, `npm run test:stress`, `npm run build:site`, `npm run check:site` and `node scripts/aeo-audit.mjs`.
5. Commit. Push, and wait for CI.
6. Set the install address to that commit: `node scripts/set-install-pin.mjs <commit>`. It changes the README, the facts and each page of the site that names it. Commit that alone.
7. Check: `node scripts/set-install-pin.mjs <commit> --check`, then install with the command of the README in an empty folder.

A push to `main` publishes the site. There is no npm release.

## Things that are easy to break

- **Strict ledger version 1** compares the submitted JSON, not the final blocks. Keep its canonicalization, digest and filter layout stable across releases. Save the ledger and blocks together. Sync still stores ids only: [limits](LIMITS.md#known-limits).
- **Companion provenance version 1** stays outside `NoteProposal` (`PROPOSAL_KEYS` and `HUNK_KEYS` remain strict) and decoupled from `operations.ts` and `document.ts` so the three-function `./engine` bundle stays under its size budget.
- **A new block needs decorations to notice the window.** ProseMirror redraws a block only when its node or its decorations change. When the window is off, the whole note still has one decoration. Without it, a note that gets shorter shows empty space.
- **The window must not grow and move in one frame.** After an edit it grows by up to 40 blocks, and is placed again one frame later. Otherwise every 26th new line is drawn twice.
- **`posAtCoords` outside of the page reads each hidden block.** Do not call it while scrolling.
- **The sync plugin sets `historyPreserveItems`.** Without it, undo loses its place after a rebase.
- **The rebase of moved text is checked by random rounds, not by reading.** After a change in `rebase`, `mergeMoved` or `repeats`, run `NOTE_TEST_ROUNDS=10000 node --test test/sync.test.mjs`. A lost, mixed or repeated text fails with its seed. Add that seed to the test of fixed rounds. Known and open: the seeds 27440 and 33008 of `REWRITE_EDITS`, and 14376 and 23770 of `clientRound` with faults and 38159 with a restart too, repeat a text. So do 117743, 124302 and 125190 of `REWRITE_EDITS`, and 111199 of `clientRound` with faults and only typing, moves, splits and joins. The same for 503284, 511658, 527864 and 534267 of the first, and 528004 of the second. A text is lost at the seeds 1121, 334051, 501276, 518185 and 538474 of the rewrite edits with phrases and undo, and at 518815 of the mixed edits with phrases and undo.
- **Sync reads and completes the state of `prosemirror-history`:** its items, their links and `addMaps`. An undo must remove only what its edit inserted, and that is written nowhere else. After an update of `@tiptap/pm`, run the sync tests with 10,000 rounds.
- **An id can also arrive as an attribute.** `setNodeAttribute` makes an `AttrStep` without a slice. Every check of ids goes through `stepIds`, which reads both. A redo gives a copy its old id back for one step, because the words of others are found by it, so `renameCopies` runs after each undo, redo and rebase.
- **Keep the two last checks, `keepWords` and `losesWords`.** They catch what the rules for moved blocks miss: in 1 to 2 of 1,000 random rounds with undo, a word was gone without them.
- **A batch must stay the same after `nextNoteBatch` returned it,** until edits of others arrive. A second try sends the same steps, and the server recognizes them by `clientId` and `seq`. After a rebase the server can never take the old batch, so a new one is made. It never ends inside a change, except when one change is larger than a batch.
- **`head` is written last.** Never write a value that the current `head` names.
- **Two copies of Tiptap.** `@blocknote/core` and `@blocknote/react` each install one. Bundles of this repository use `scripts/demo-dependencies.mjs` to keep one. A normal app works with both.
- **A change of `editable` makes a new `EditorView`.** BlockNote mounts the editor again. Never keep a view: sync asks its plugin for the current one.
- **A note of up to 150 blocks is opened by the new editor itself,** a longer one is put into an empty editor. The first way renders the note twice, the second builds the plugin views twice (`src/note-state.ts`).
- **BlockNote is pinned.** The lossless opening uses its schema objects, and the window has its own list numbers. After an update, run every test and the browser tests.
- **`.bn-block-group` is needed in each copied editor,** or list and heading styles are missing (`src/inert-editor-shell.ts`).
- **`overflow` and `contain` on blocks.** `contain: content` made opening a long note grow with the square of its length. Now it is `contain: layout style`.
- **The dates in `site/sitemap.xml` come from Git.** Before a commit, the generator uses the date of the file in UTC; after it, the date of the commit. If `aeo-gen.mjs --check` fails right after a commit, run it again and commit the change.
- **`server/uv.lock` and `package-lock.json` must name only the public registries.** On a machine with a package mirror, the tools write the mirror's address into them.

## Hand over

Write down the commit, the system, the exact commands with their last lines, and what you did not check. Keep test data synthetic.
