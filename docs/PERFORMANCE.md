# Performance

These are development-machine measurements, not phone measurements. The large-table and indexed-rebase comparisons use a Linux machine; the earlier results below use a Mac. Measure your own notes on your own devices.

## How it was measured

| | |
| --- | --- |
| Before | `afe6826633284a389e6334014705b84dce8fab92`, version 0.2.0 |
| After | version 0.3.0. Browser: `c0fdcf9333da3116ed7b612cd7180cedbec6e09c`. Without a browser: `2aaf31f8cc202d62c0a84def43d2a95dae3b873a`. The engine, the editor and sync changed after these commits, and the tables were not measured again, except for opening 50 blocks and the sizes. Voice: `c510ff73b7b760616225ee0079dbcea21cb74cd7`, also the same code |
| Machine | Apple M5 Pro, 15 cores, 48 GB, macOS 27.2.1 |
| Runtimes | Node 24.24.0, Chromium 153 without a window |
| Load | Other programs ran. The load average was 20 to 75 for the values before, and 29 to 132 for those after. The values marked † are from an earlier run at 165 to 171. So a ratio from this page is only a rough guide. Counts and sizes do not depend on the load. |

`n` is the number of measured values. With fewer than 20 there is no p95.

**Measure the editor yourself.** This mounts `NoteEditor` in headless Chrome, opens notes, types and presses Enter. `--out` writes every sample and the environment as JSON:

```sh
node scripts/bench-editor.mjs --blocks 50,10000,100000 --opens 5 --keys 60 --out bench.json
```

`--windowing off` shows the same note with all blocks in the page. `CHROME_BIN` sets another browser. The tables below come from a larger harness that also starts version 0.2.0 beside this one. It needs a build of both, so it is not in this repository, and its values can differ from those of the script.

```sh
npm run test:performance     # bundle sizes, and document work without a browser
# A plain BlockNote editor with 10,000 blocks, without NoteEditor. It needs the path of Chrome:
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/bench-long-doc.mjs --chrome
```

## Long notes in the browser

Mixed blocks: 1% tables, 5% code blocks of 16 lines, 10% short items, quotes, and paragraphs. Time to the frame after a key.

| Case | n | Before | After |
| --- | ---: | ---: | ---: |
| Open 10,000 blocks, median | 5 | 2,088 ms | 135 ms |
| Open 100,000 blocks | 1 | 488,368 ms † | 1,116 ms |
| Type at 10,000, p95 | 100 | 27.7 ms | 14.9 ms |
| Enter at 10,000, p95 | 30 | 32.5 ms | 15.2 ms |
| Type at 10,000, processor slowed 4 times, p95 | 60 | 136 ms | 22.5 ms |
| Enter at 10,000, processor slowed 4 times, p95 | 30 | 197 ms | 38.9 ms |
| Type at 100,000, p95 | 30 | 469 ms † | 22.6 ms |
| Enter at 100,000, p95 | 30 | 553 ms † | 55.6 ms |
| Frames while scrolling at 100,000, p95 | 106 | 417 ms † | 33.3 ms |
| JavaScript heap at 100,000 | 1 | 223 MB † | 112 MB |
| Elements in the page at 100,000 | 1 | 760,197 | 100,480 |

- The window starts above 2,000 top-level blocks. Below that nothing is left out, and typing is as fast as before.
- A slowed processor is not a phone. No phone was measured.
- The memory of the whole page process at 100,000 blocks was 360 MB. Two runs of the version before gave 1,683 and 264 MB, so it proves nothing.
- A jump with the scrollbar to another place in 100,000 blocks showed text after 58 ms (median of 10).

**Slower than before.** Opening a small note takes a little longer. Measured before the last changes of sync, which a plain editor does not load. Three runs with 150 opens of each version in turns, 50 blocks, median:

| Run | Before | After | |
| ---: | ---: | ---: | ---: |
| 1 | 21.8 ms | 23.7 ms | +8.7% |
| 2 | 22.2 ms | 23.5 ms | +5.9% |
| 3 | 22.4 ms | 23.5 ms | +4.9% |

The largest part was the BlockNote schema: each editor built it again for unknown content, which took 3.3 ms. Now all editors share one. Notes of up to 150 blocks also go straight into the new editor. What is left comes from the wider schema and the plugin for long notes.

## Large tables

A table of two plain text columns (200 and 180 px). Linux, 64-core x86_64, Node 24.23.0, headless Chromium 159. Each run warms up with 100 rows, opens once, scrolls 240 px per frame and types in a cell halfway down. Scroll and keyboard results exclude five warmups.

| Rows and editor | Open, ms (n=1) | Scroll frame p95, ms (n=100) | Key to screen p95, ms (n=40) | Rows with cells at open |
| --- | ---: | ---: | ---: | ---: |
| 10,000, before (`88309ad`) | 79,749.7 | 16.8 | 83.8 | 10,000 |
| 10,000, new loader, windowing off | 1,214.7 | 16.8 | 109.2 | 10,000 |
| 10,000, new loader, auto | 307.0 | 16.7 | 32.8 | 60 |
| 100,000, new loader, auto | 2,001.6 | 66.7 | 185.6 | 60 |

```sh
node scripts/bench-table-window.mjs --rows 10000 --windowing off
node scripts/bench-table-window.mjs --rows 10000
node scripts/bench-table-window.mjs --rows 100000
```

These are separate runs, not a controlled comparison. The final three rows were measured together after integration tests finished (one-minute load average 56 to 40 on 64 logical cores). During concurrent test suites, with load around 96, 10,000-row typing p95 rose to 157.0 ms with windowing and 291.9 ms without it.

Most of the opening improvement comes from converting independent rows without rebuilding the entire grid for each cell. Windowing then avoids rendering most cells. It does not remove rows from the model or the empty row elements from the page. **100,000 rows opened, but typing missed the 50 ms goal.** A table with rowspans linking many rows can also cost more to open and render. See [limits](LIMITS.md#known-limits).

## Changes without a browser

10,000 paragraphs of about 65 characters, edits in the middle.

| Case | n | Before | After |
| --- | ---: | ---: | ---: |
| Open the document, median | 10 | 23.2 ms | 20.7 ms |
| Delete one block by its id, p95 | 200 | 8.85 ms | 0.99 ms |
| Format one block, p95 | 200 | 7.33 ms | 1.56 ms |
| Delete 5,000 blocks, median | 3 | 2,002 ms | 2.4 ms |
| `replaceText`, p95 | 100 | | 0.33 ms |
| Accept one hunk, p95 | 100 | | 0.60 ms |
| `noteBlocks` after one edit, p95 | 100 | | 0.23 ms |

## Sync

### Indexed rebase

100,000 paragraphs, 200 unsent inserts in 200 blocks and 50 remote inserts in different blocks. Linux, 64-core x86_64, Node 24.23.0. Two alternating runs per version, each with 3 warmups and 20 fresh samples. One-minute load average 21 to 32. Document creation, typing the original edits and garbage collection before the rebase are outside the timed interval.

| Time, ms (n=40) | Before (`88309ad`), median | After, median | Before, p95 | After, p95 |
| --- | ---: | ---: | ---: | ---: |
| Rebase | 792.80 | 25.88 | 1,454.83 | 40.80 |
| Rebase including `state.apply` | 794.01 | 27.22 | 1,457.51 | 42.06 |
| First letter after the merge | 1.85 | 2.93 | — | — |

Rebase including application was **29.2 times faster at the median and 34.7 times faster at p95** for this workload. Results depend on load: a separate earlier baseline gave 688.35 ms median and 884.93 ms p95, and the new code reached 143.28 ms p95 during parallel stress tests. The first subsequent edit cost about 1 ms more at the median. **This speedup is for text inserts, not all offline merges.** Deletes can still scan the document, and structural changes can force a full copy. In a separate 15-sample run with 20 of the 200 local changes replaced by deletes, the median rebase time fell only from 660 to 301 ms.

The rebase shares immutable pages between step snapshots and indexes positions by page size. Only concurrent structural edits need to track stray text for the duplicate check. The editor and confirmed document receive ordinary ProseMirror fragments. In 653 seeded comparisons with `88309ad`, the documents, conflicts (1,020), pending edits and inverses, selections, undo and redo matched. The 100,000-paragraph comparison also matched. The randomized sync suite passed with `NOTE_TEST_ROUNDS=10000`.

Run `node --expose-gc scripts/bench-sync.mjs` to measure the same workload on the current build. This script uses one process; the comparison above used fresh processes for each run and checked outputs independently.

### Earlier measurements on the Mac

| Case | n | After |
| --- | ---: | ---: |
| Rebase of 200 unsent inserts in 200 blocks on 50 others, 10,000 paragraphs, p95 | 40 | 27 ms |
| The same in 100,000 paragraphs, p95 | 40 | 376 ms |
| One typed letter: p95 with the plugin minus p95 without it | 1,000 | 0.03 ms |
| Save 1,000 unsent inserts, p95 | 200 | 0.21 ms |

After these values, sync got a check that counts the words after a rebase. When both people moved a block, a rebase then took 33 ms instead of about 12 ms at 10,000 paragraphs, and 340 ms instead of about 270 ms at 100,000 (median of 5, one more change of the check came after that).

Random rounds, 3,000 of each test, with lost, repeated and late answers, a restart, undo and redo: 0 lost words, 0 repeated edits, and the same note on each device. With the first form of that check, 100,000 rounds of each of six mixes lost no word, and [four rounds](LIMITS.md#known-limits) of the mix with copied blocks repeated one. The earlier implementation had 820,000 rounds of 15 mixes, at least 20,000 of each: no block id twice, [five texts lost after an undo or a redo, and nine repeated ones](LIMITS.md#known-limits). A run of 30 real minutes with 78,946 edits kept a heap of 17.1 to 17.5 MB.

In the example with 200 devices in one process, one edit takes 0.53 ms, before 0.17 ms. The old example was faster and lost offline words in 801 of 1,000 rounds.

## Voice uploads

A fake recorder and an instant server, 12 MB of audio for 25 minutes:

| Recording | Before | After |
| ---: | ---: | ---: |
| 1 minute | 7.4 MB | 2.9 MB |
| 5 minutes | 181 MB | 15.1 MB |
| 25 minutes | 4,505 MB | 76.3 MB |

## Size

Bundles by esbuild 0.28.1, minified, after gzip, without the dependencies. A test fails when one grows by more than 3%.

| What you import | Bytes |
| --- | ---: |
| `./engine`, everything | 28,878 |
| `openNote`, `noteBlocks`, `applyNoteOperations` | 11,912 |
| `./sync`, everything | 19,552 |
| `createNoteSync`, `loadNoteSync`, `noteSyncPlugin` | 18,793 |
| `proposeNoteFormat`, `createNoteFormatTransaction` from `./core` | 3,399 |

The goals were 15 kB for the engine and 6 kB for sync. Both are missed. In the engine, the block commands and the format code are part of it. In sync, the rules for moved blocks, for an undo, for the reports and for the storage checks take about two thirds: each one stopped a loss that random tests had found.

## Folders and note cards

At `cb17cdc`, run `npm run build` and `node scripts/bench-library.mjs`. On Linux x64, 64-core x86_64, Node 24.23.0 and headless Chrome 159 at 1280 × 900, the frame interval was **16.70 ms median and 16.70 ms p95**. The script mounts 100 folders and 500 cards together, warms up for 20 frames, then measures 480 animation-frame intervals while scrolling 22,968 px to the final note and back. It fails above 20 ms p95. The idle pocket uses no transform: even a zero-degree 3D rotation kept a compositor layer alive for every closed folder.
