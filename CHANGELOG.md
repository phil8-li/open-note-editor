# Changelog

There are no tags and no npm releases. A version is a commit on `main`, and the README names the commit to install.

## Unreleased

- **Auto Format motion (`ink`, native iOS Metal, and parity tooling).**
  - Added the lazy-loaded `"ink"` style (`./ink`, `./ink.css`, 520 ms forward / 440 ms reverse / 160 ms reduced motion): monochrome reading-order brush front with WebGL2 distance-field rendering, DOM fallback, and press-and-hold gather anticipation (`startInkAnticipation`). `"siri-wave"` remains the default; `"siri"` and `"waves"` remain aliases; unknown names still fall back to `"siri-wave"`. `./ink` stays outside `./core` (budget 25,566 bytes gzip in `test/package-size.test.mjs`).
  - Added `src/motion-spec.ts` as the single source of truth for shared motion constants (220 standalone exports), synced to `ios/Sources/NotesCore/NoteMotionSpec.generated.swift` and `ios/Sources/NotesUI/Transitions/NoteMotionShaders.metal` via `scripts/sync-motion-spec.mjs` (enforced with `--check` in CI), paired with pure reference evaluators (`src/motion-reference.ts`, `NotesCore`), 207-seed × 12-timestamp parity fixtures (`test/fixtures/motion-vectors.json`), and CPU/WebGL2 picture parity checks (`scripts/motion-picture-parity.mjs`).
  - Added native iOS 18 Metal Auto Format transitions (`siriWave`, `ink`, `blueprint`) in `ios/Sources/NotesUI/Transitions/` with `EnvironmentValues.noteFormatTransitionStyle`, `View.noteFormatTransitionStyle(_:)`, `NoteTextFormatTransitionController`, `NoteEditorCommands` hooks, sRGB private textures via blit upload, 160 pt capture margin, 250 ms slow-first-frame skip, 160 ms reduced-motion crossfade, and `NoteHeadingTransition` fallback when Metal is unavailable.
  - Added the side-by-side **Motion Lab** demo route (`/motion-lab.html`, `examples/motion-lab.{html,tsx,css}`) and headless Chrome measurement scripts (`scripts/motion-record.mjs`, `scripts/motion-repeat.mjs`, `scripts/motion-review-sheet.mjs`).
  - Updated `siri-wave`, `blueprint`, `gemini`, and `NoteEditor` lifecycle to settle on `compositionstart`, outside edits, container width changes, and scroll; added a 250 ms slow-first-frame skip across all engines; shortened `blueprint` and `gemini` unreadable spans and handoff windows; fixed `siri-wave` dark-mode checked marker cutout and complementary `plus-lighter` handoff; fixed `gemini` native inline color restoration; and resolved `oklch()` / wide-gamut CSS ink colors via an sRGB 2D canvas in `ink` WebGL2 (`resolveInkRgb`).

- Preview level 2 headings offline with `localHeadingPlan` in `./core` and `NoteFormatEngine.localHeadingCandidates` in Swift. Selecting a title still uses the following paragraph for context.
- Align Swift `NoteFormatEngine.localHeadingCandidates` with TypeScript's ECMAScript trim set and UTF-16 code-unit checks via a shared fixture (`test/fixtures/local-headings.json`), ship the offline bilingual example (`examples/local-headings.mjs`) and optional Siri Wave helper (`examples/local-headings-transition.mjs`), add an optional TextKit 2 visible-heading-glyph sweep in `NotesUI`, and widen optional peer dependency ranges to `@phil8-li/open-design-system` `^0.1.0 || ^0.2.0` and `@phil8-li/open-icon-library` `^0.1.0 || ^0.2.0 || ^0.3.0` (while keeping `0.1.0` dev pins and CI).

- Optional [selection comments](docs/COMMENTS.md) for both React editors. The new `./comments` and `./comments.css` entries provide mapped highlights, margin cards, a scrollable popover and a reusable thread view. Mod+Alt+M starts a comment or opens a highlighted thread at the caret. Version 1 ranges verify exact offsets, the full quote and a fingerprint of the endpoint text. Save `controller.savedRanges(doc)` with the note to preserve mapped positions and deletions through reload. A late save response or an undo elsewhere in the paragraph cannot restore a deleted highlight. Drafts survive closing and can use a per-note store. The page-level composer supports mentions. Stop remains available during a send, and a failed replacement shows an error.

- Fixes in the new comments and selection toolbar. Choosing a person while an input method composes no longer blocks Enter and Send. The menu of an entry in a scrolled thread opens beside its button. Comments keep working when `editor.isEditable = false` interrupts a composition. The items of More are marked as disabled in a read-only note, and Clear formatting no longer moves the focus there.

- `NoteFormattingToolbarController` accepts an optional `boundary` element. Its visible area determines which controls fit and how far the bar can move beyond a narrow text column.

- The selection toolbar fits the visible editor pane and leaves composing keys to the input method. List and block conversion are unavailable across tables or images. The CSS classes `one-turn-into-check` and `one-selection-bar-hint` have been removed.

- The [desktop selection toolbar](docs/API.md#selection-toolbar-in-a-custom-surface) shows the current style, list and alignment controls, and a More menu. Pass `onComment` for Comment and Mod+Alt+M, or `toolbarItems` for custom controls before Comment on wide screens. Import `NoteFormattingToolbarController` from `./toolbar` and load `./toolbar.css` for a custom surface. The full editor already includes these styles. The bar hides while focus is elsewhere. Hosts draw their own draft highlight. Nested list conversion resolves the selected blocks once. Undo separates typing from the preceding block conversion. Mixed links open with an empty URL and a Remove link button. The form fits a 320 px pane. Color arrows follow the writing direction and More treats host buttons as menu items. The link button and Mod+K both ignore multi-cell selections. `./react` still needs neither UI package.

- [Folders and note cards](docs/API.md#folders-and-note-cards) in `./library` and `./library.css`, with a [runnable example](examples/library.tsx). Drag, keyboard and menu moves share one host callback. The iOS collection uses native paper previews. No new package dependency.
- **[Approve once](docs/ENGINE.md#approve-once).** `applyApprovedNoteProposal` applies each approved hunk whose block is still the same, also when it moved, and reports `applied`, `moved`, `changed`, `duplicate` or `deleted` for each one. A copy is never changed. One undo takes back only this batch.
- The editor uses the same rules for a format of the note, a block or a selection. Before, a format in the review stopped when a level 2 heading had changed above a level 3 heading, a deleted block was not reported, and one changed block refused a whole selection.
- The place of a voice note follows its words through a split, a join and a move. A new block with the id of a deleted one does not get the voice note.
- A line with a colon at its end is offered as a heading when the next paragraph is prose and at least twice as long. `Name:` above a short line is not offered any more.
- **Large tables.** The editor opens independent rows in groups. Above 2,000 rows it mounts cells near the viewport, selection and focus, keeping overlapping rowspans together. `windowing="off"` mounts them all. [Measurements and limits](docs/PERFORMANCE.md#large-tables)
- **Offline sync.** Large rebases share indexed pages of blocks between intermediate documents. The server protocol, saved records and undo grouping are unchanged. [Measurements](docs/PERFORMANCE.md#sync)

- Hosts with an exhaustive switch over `NoteFormatError` or `NoteOperationError.Code` must handle the new `.protectedBlock` case.

- [Phone editors](docs/NATIVE-IOS.md#protected-blocks) now protect read-only blocks, host-selected ids and their descendants. Edits across them are refused as a whole. Selection and copy remain available.

- Standalone [phone editors](docs/NATIVE-IOS.md) can bind commands, attach keyboard tools, swap input views and restore focus and selection after a panel.

- **`NotesUI`, a [Swift package for iOS 18](ios/README.md).** Library, folders, editor, comments, reviewed formats, drafts and conflicts, on the same note JSON. Unknown blocks, keys, key order and number text are kept. `node ios/Scripts/verify-e11-roundtrip.mjs` compares it with the web engine. The npm package does not contain it and did not change.
- **Optional [strict operation ledger](docs/ENGINE.md#strict-operation-ids).** Detect a changed payload or destination under one id. Report missing proof as `unknown` and refused proposal hunks in `refused`. Sessions save bounded evidence; editors can save `noteOperationLedgerRecord(state)`. The default id-only behavior and sync storage format are unchanged.
- **Companion [per-hunk proposal provenance and relocation](docs/ENGINE.md#per-hunk-provenance-and-relocation).** `bindNoteProvenance`, `readNoteProvenance`, `reviewNoteProposal`, and `relocateNoteHunk` track source versions per hunk and transitive `needs` dependencies beside an unchanged `NoteProposal`, keep missing proof strictly `unknown`, and relocate pending `replaceText`/`insert`/`move` hunks explicitly without guessing duplicates or overwriting user edits.

### Fixed

- Approving a table cell after accepting an unrelated paragraph edit now works when the reviewer reads the updated note.

- Undoing a proposed row or column rename no longer blocks a pending edit to a cell whose original labels are restored.

- Older proposals keep property order across dependent edits. Saved moves can be redirected when the moved blocks still match their original fingerprints.

- Saved proposals can again match unchanged blocks and table cells after reopening a session. New fingerprints still ignore the order of keys in preserved JSON.

- Proposal checks and approved formats ignore key order in preserved JSON, including nested properties and styles. The folder caption mask follows the configured caption delay.

- Direct acceptance records proof for later approvals. Cell edits recognize row and column labels changed by the same proposal. A returned proposal still proves prior approvals after reopening a note with an id-only ledger. Streams keep the original read, including parent and container attributes.
- Whole-note formatting removes empty spacers even when paragraph types stay the same. Format outcomes retain the plan’s hunk ids, including inserted headings. Folder captions use the theme’s speed and duration bounds.
- Duplicate hunk ids and incomplete approvals can no longer authorize changes. Checks cover anchors, formatting, properties and the cells an edit reads. Special document keys survive round trips. The editor reports each outcome. Strict ledger refusals no longer look like successful duplicates.
- Table shortcuts stay inside windowed tables. The README example preserves drafts with malformed block entries and reports failed saves.
- Native paper colors, card metrics and animation times accept theme overrides. iOS shards verify executed tests against Xcode’s inventory.
- Cell approvals ignore edits outside the cell and its identifying labels. Format reviews use unchanged siblings to recognize moved blocks. Recreate older insertions and moves saved with empty anchor fingerprints.
- On Node 26.8.2, gzip size changed from 28,878 to 29,237 bytes for `./engine` (+359 including approval replay, label checks and fingerprint compatibility) and from 97,293 to 97,301 bytes for `./core` (+8). The extra 8 bytes keep partial selections keyed by document ids such as `__proto__` in a null-prototype object. The full engine and core limits are 29,291 and 98,274 bytes.

## 0.3.0

A document engine without a page, optional sync, and long notes. Apps for 0.2.0 run without a change. [How to upgrade and go back](docs/MIGRATION.md)

### Added

- **`./engine`.** Open, read, change and search a note in Node.js. Typed operations, also for one table cell, each call checked, applied once and undone in one step. A session that saves the ids of applied operations, and `appliedNoteOperations` for the editor. Schema versions with migrations in both directions. Markdown without a DOM. [Engine](docs/ENGINE.md)
- **Proposals.** Changes as JSON beside the note, with an author and sources. Stream text into them, preview, accept a part. An edit in another block does not break them.
- **`./sync`.** Offline edits, rebase, a saved queue with the ids of applied operations, an undo that keeps the words of others, and a report of each text that lost its place. You write the server. [Sync](docs/SYNC.md)
- **Unknown content is kept.** A block, inline item, style or property of another version opens, shows a label, and is saved as it was.
- `NoteEditor`: the props `windowing`, `extensions` and `uploadFile`. Without `uploadFile`, a pasted or dropped file now gives a message. Before, nothing happened.
- `./core`: the option `operationId` for voice and transcript builders, `expected`, `replaced` and `keptBlockIds` for `createVoiceReplaceBlocksTransaction`, and `OPERATION_META_KEY`.
- Voice: a recording whose last upload failed is kept, with "Try again", "Save audio" and "Review text". `VoiceCaptureError` and `VoiceNoteError` have `audio` and `retry`. New option `interimWindowMs`, new `reviewKeptText` in `useVoiceNote`.
- Commands `test:smoke`, `test:regression`, `test:integration`, `test:compatibility`, `test:performance`, `test:stress`, `test:soak`, and tests of the mounted editor in Chrome.
- Examples `headless-engine.mjs` and `offline-note.mjs`. Pages for the engine, sync, voice, the API, every public name, limits, compatibility, performance, migration and troubleshooting. The tests run their samples.
- `scripts/bench-editor.mjs` measures the mounted editor: open, type and Enter, at any length of a note.
- `scripts/set-install-pin.mjs` sets the commit of every install command.

### Changed

- **Long notes:** above 2,000 top-level blocks, only the blocks near the view and the caret are in the page. 100,000 blocks open in about a second on the development machine, before in minutes. The browser's own search sees only the blocks in the page. Printing has every block up to 10,000. A format of the whole note has no animation and no replay there. [Numbers](docs/PERFORMANCE.md)
- **A format keeps** the color, highlight and alignment of a block.
- **An edit during a format** no longer refuses it. Changed blocks keep the person's version. In `./core`, the builders for a block and for a selection need only that their blocks did not change, and they also format blocks inside a quote or a list item.
- "Revert to raw" keeps a voice block that the person edited, and adds the other version below it.
- Live dictation sends windows of at most 20 seconds. `result` in `onInterim` describes only the last window.
- `snapshot.blocks` is computed when it is read.
- Delete, align and format of many blocks grow in line with the note, before with its square.
- `examples/collab-three-peers.mjs` uses `./sync`.
- Opening a small note takes 1 to 2 milliseconds longer.
- CI runs on Node.js 22, 24 and 26.

### Fixed

- The collaboration example lost words when a device had more than one offline edit.
- A note with an unknown block stopped the editor, and an unknown property was lost at the next save.
- A format during a composed Chinese or Japanese word lost the chosen characters.
- Keys pressed after a format of the whole note were lost, because the focus was gone.
- With `formatReviewMode="dialog"`, a successful format ended with "The note changed. Request a new format."
- A voice format in a very long note first turned the whole note into Markdown.
- A nested to-do did not change when its parent was selected too.
- The buttons of the review dialog touched its edges on a phone.
- `node examples/collab-three-peers.mjs` did nothing in a folder with a space in its name.
- `server/uv.lock` could not be installed outside of one network.

## 0.2.0

The editor with checked AI formatting, three format animations, Fast-justify, voice notes with a local speech server, `./core` and `./react`, phone layouts and table helpers.
