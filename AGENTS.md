# Working on Open Note Editor

**Purpose.** Let people and programs change the same structured note safely: a React editor, a headless engine with checked operations and proposals, and optional sync and voice.

**If you only use the package,** read [README.md](README.md) and [INTEGRATION.md](INTEGRATION.md). Copy samples from [docs/ENGINE.md](docs/ENGINE.md), [docs/SYNC.md](docs/SYNC.md) and [docs/VOICE.md](docs/VOICE.md): the tests run them. Look up names in [docs/EXPORTS.md](docs/EXPORTS.md).

**If you change the package,** read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and go on here.

## Correct integration, in eight rules

1. Store `blocks` or a `NoteFile`, not Markdown.
2. Change a note with `applyNoteOperations`, a proposal, or a builder of `./core`. Never write blocks of a model to a database.
3. Give every commit that can be repeated an `operationId`. Install `createNoteOperationLedger({ applied })` in the editor, and save `appliedNoteOperations(state)` with the note.
4. Pass `extendNoteProposal` the document that the assistant read, not the newest one.
5. Check the permission on your server before each write. Nothing here does it.
6. Do not dispatch a change while `view.composing` is true.
7. With sync: one editor for one note, a new `clientId` for each page load, `loadNoteSync` before `createNoteSync`.
8. Show conflicts and `durable: false` to the person.

## Map

| Path | Content |
| --- | --- |
| `src/` | The source. [Each file](docs/ARCHITECTURE.md#files) |
| `dist/` | Built by `npm run build` and committed. Never edit it |
| `test/` | [Which file tests what](docs/TESTING.md#which-file-tests-what). `test/browser/` needs Chrome |
| `examples/` | Three programs that run with Node.js, a server handler, and the demo |
| `docs/` | One subject for each page. The README has the list. `EXPORTS.md` is generated |
| `scripts/` | Build, demo, site, benchmark, `export-index.mjs`, `set-install-pin.mjs` |
| `site/`, `scripts/entity.json` | The project page and its facts. `scripts/aeo-gen.mjs` writes `index.md`, `setup.md`, `llms.txt`, `compare/`, `robots.txt`, `sitemap.xml` and the JSON-LD in `index.html` |
| `server/` | Speech server in Python, optional |

## Commands

```sh
npm ci
npm run check
npm run test:integration
npm run build && node scripts/export-index.mjs
node scripts/aeo-gen.mjs --check && node scripts/aeo-audit.mjs && npm run check:site
```

Run the first four before you say that a change is done, and the last one for a change of the site or of a fact. For sync and operations also `npm run test:stress`. [All commands](docs/TESTING.md#commands)

## What must not change

- The [10 invariants](docs/ARCHITECTURE.md#invariants).
- Entries, names, props and the JSON of a note from 0.2.0. New parameters are optional and last. `test/compatibility.test.mjs` proves it: do not change its fixtures.
- The names `unknownBlock`, `unknownInline`, `preservedProps`, `preservedStyles`, and the sentence "The note changed. Request a new format.": apps compare it.
- The batch format and the storage record of sync. An addition needs a new version in the record.
- `./engine`, `./sync` and `./core` import no React and no UI package. `./sync` imports only `@tiptap/pm`.
- No new runtime dependency, no telemetry, no request that the app did not ask for, no note text in an error.
- MIT and third-party notices. Synthetic test data only.

## Budgets

| What | Limit | Guard |
| --- | ---: | --- |
| `./engine`, everything / the three main functions | 29,291 / 11,930 bytes after gzip | `test/package-size.test.mjs` |
| `./sync`, everything / the client | 19,575 / 18,816 bytes | the same |
| `./core`, everything / two format functions | 98,274 / 3,500 bytes | the same |
| `./ink`, everything (lazy-loaded transition) | 25,566 bytes | the same |
| An edit at 10,000 blocks, without a page, p95 | 8 ms | Measure: [PERFORMANCE.md](docs/PERFORMANCE.md) |
| Key to screen at 10,000 blocks, p95 | 50 ms | Measure |
| Memory of a sync session | 5 MB for each hour | `npm run test:soak` |

Work for one edit must not grow with the square of the note. Read a block, not the document.

## Add a feature

1. Find two real uses. With one, write an example instead.
2. Choose the lowest layer that can hold it: the engine before the editor, a function before an option.
3. Write a failing test. For an operation or a sync rule, add it to the random rounds too (`test/sync-rounds.mjs`).
4. Write the code. Build a transaction, check it, return it. Do not dispatch in the engine.
5. Bound every list, queue and cache. Make each long job stoppable.
6. Describe it in the page of its entry, and its errors and bounds in [docs/LIMITS.md](docs/LIMITS.md). Add it to [CHANGELOG.md](CHANGELOG.md).
7. Build, and commit source, `dist/`, tests and pages together.

## Release

[Steps](docs/HANDOFF.md#release). The install address names a commit, and is set last: `node scripts/set-install-pin.mjs <commit>`.

## Known traps

- The samples in the pages run in `test/docs.test.mjs`. A change of an output needs a change of the page.
- A new test changes `jsTestCases` in `scripts/entity.json` and the numbers in `site/index.html`.
- `extensions` takes the result of `createExtension`, not a plain object, or TypeScript refuses it.
- Without the ledger plugin, an insert that a person removed comes back when the commit is repeated.
- A hunk next to a block that an earlier hunk changes needs that hunk.
- `toFile()` and `snapshot.blocks` are yours. The array of `noteBlocks` shares its blocks with a cache: do not change them.
- [Things that are easy to break](docs/HANDOFF.md#things-that-are-easy-to-break)
