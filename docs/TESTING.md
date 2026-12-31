# Testing

## Commands

Run them from the root, after `npm ci`. The times are from one busy development machine.

| Command | What it proves | Time |
| --- | --- | ---: |
| `npm run test:smoke` | Open, format and the window work without a browser | 9 s |
| `npm run check`, the same as `npm run test:regression` | Types, and all tests without a browser | 30 s to 5 min |
| `npm run test:integration` | Three examples, sync, package entries, and the mounted editor in Chrome | 30 s to 8 min |
| `npm run test:compatibility` | A note and every name of version 0.2.0 | 30 s |
| `npm run test:performance` | Bundle sizes, and document work at 10,000 blocks | 5 s |
| `npm run test:approved` | 100,000 concurrent edit rounds with an independent record, full editor text, subset approvals and undo. Set `NOTE_TEST_SEED` to change the seed. | Varies |
| `npm run test:stress` | 10,000 rounds of each random test. `NOTE_TEST_ROUNDS` changes the number | 20 min |
| `npm run test:soak` | A sync session of real minutes with a memory limit. `NOTE_SOAK_MINUTES`, 5 if not set | 5 min |

- The browser tests need Google Chrome or Chromium. `CHROME_BIN` sets the path.
- `npm test` alone skips one test, the soak.
- `npm run build` then `node scripts/bench-library.mjs` scrolls 100 folders and 500 cards down and back in Chrome. The script prints the median and p95 frame interval and fails above 20 ms p95.
- `node scripts/bench-editor.mjs` measures the mounted editor in Chrome: [PERFORMANCE.md](PERFORMANCE.md#how-it-was-measured).
- `node scripts/bench-table-window.mjs --rows 10000` measures opening, scrolling and typing in a table. Add `--windowing off` to mount all cells.
- `node --expose-gc scripts/bench-sync.mjs` measures rebase, application and the first letter after a merge at 100,000 paragraphs.
- A page that does not answer for 3 minutes (5 for the large-table comparison) fails its test, and Chrome is closed. In CI, a job ends after 45 minutes.
- The speech server has its own tests, without a model or a GPU: `cd server && uv run pytest test_server.py -q`. They need a Mac with Apple Silicon, because its packages do.
- The site: `npm run build:site`, `npm run check:site`, `node scripts/aeo-gen.mjs --check`, `node scripts/aeo-audit.mjs`.
- Format motion parity and recording: `node scripts/sync-motion-spec.mjs --check` checks `src/motion-spec.ts` against the generated Swift and Metal constants; `node scripts/motion-picture-parity.mjs --webgl2` compares rendered TS, WebGL2 GLSL, and Swift frames; `node scripts/motion-record.mjs`, `node scripts/motion-repeat.mjs`, and `node scripts/motion-review-sheet.mjs` record fixed-clock strips, handoff diffs, repeat runs, and review sheets in Chrome.

**The Swift package:** `swift test` runs its core on Linux, and `node ios/Scripts/verify-e11-roundtrip.mjs` sends notes from the web engine to the native core and back. It needs a Swift 6 toolchain. The views need a Mac with Xcode 16 and an iOS 18 simulator: [commands](../ios/README.md#check-it).

**Before you say that a change is done:** `npm run check` and `npm run test:integration`. For a change of sync or of operations also `npm run test:stress`.

## Which file tests what

| Subject | Files in `test/` |
| --- | --- |
| Engine | `engine-document`, `engine-operations`, `engine-proposals`, `approved-edits`, `engine-hosts`, `block-actions` |
| Opening and saving in the editor | `note-state`, `note-snapshot`, `compatibility` |
| Sync | `sync` with `sync-rounds.mjs`, the random edits and their check; `collab-and-long-audio` |
| Formats | `auto-format`, `local-headings`, `agent`, `format-detector`, `format-undo`, `note-commits` |
| Long notes, large tables, line breaking | `block-window`, `table-window`, `fast-justify` |
| Voice | `voice-anchor`, `voice-format`, `voice-recovery`, `server-lock` |
| Library previews, geometry, drag, menu and keyboard moves | `library`, `browser/library` |
| Comment anchors, layout, mentions and state | `comments` |
| Interface parts | `menus`, `block-controls`, `editor-ui`, `floating-position`, `inert-editor-shell`, `mobile-posture`, `table-layout` |
| Animations | `format-transition`, `content-transform`, `siri-transition`, `siri-wave-transition`, `gemini-transition`, `waves-transition`, `blueprint-transition`, `ink-transition`, `motion-parity` |
| Package | `package-entrypoints`, `package-size`, `css-package` |
| Fixed defects | `hardening-regressions`, `polish2-regressions` |
| Documents and site facts | `docs` |
| The mounted editor in Chrome | `browser/editor`, `browser/comments`, `browser/table-window`, `browser/docs`, `browser/selection-toolbar`, `browser/local-headings` |

## Rules for tests

- Random tests have a fixed seed. A round that failed becomes a fixed seed in a test.
- A fix comes with a test that fails without it.
- Do not raise a limit to make a test pass. The size limits are the measured size plus 3%.
- In a random run of sync, one lost word, one repeated word, one word that nobody wrote or one block id that is there twice fails, for any number of rounds. Only an undo may repeat a text.
- Each `js` sample in the documents runs, and must print the block below it. Each `ts` and `tsx` sample must pass the type check.

## Check an archive

```sh
npm pack --dry-run
```

Read the file list. For a real check, run `npm pack`, install the file in an empty folder outside of this repository, and import `./engine`.

## What no test covers

Real phones, also for the Swift package, Safari, Firefox, a real input method, a screen reader, a microphone, a speech model, a real network, a server with a database, a paper print. If you check one by hand, write down the version, the device and the steps in [HANDOFF.md](HANDOFF.md).
