# Open Note Editor handoff

The `/table-layout` export offers pure column counting, width planning, nested table lookup and an optional DOM measurement helper. It understands colspan and uses the content box.

## Start here

Read [requirements](REQUIREMENTS.md) and [architecture](ARCHITECTURE.md). Exercise `fitNoteTableColumns(content, availableWidth)` before changing the implementation.

An editor fits a merged-cell table into a narrow panel, undoes the operation and reopens it without losing marks or block IDs.

## Hardening summary (`feat/hardening-20261223`)

- **ProseMirror inline selection positions**: Fixed `blockContainer` TextSelection positions in `test/auto-format.test.mjs` (`3 .. doc.content.size - 3`) and verified zero `blockContainer` inline-content warnings across `npm run check` (`test/hardening-regressions.test.mjs`).
- **Local voice finalization race**: Added a synchronous `finalizing` guard and detached recorder handlers at entry to `transcribeFinal()` in `src/local-voice-provider.ts` so `recorder.stop()` throwing plus a late `onstop` can never double-upload or double-fire `onFinal`.
- **`useVoiceNote` isolation & draft preservation**: Cleared `deletedRef` and `discardedRef` on `noteId` switches (blocking cross-note record/draft restores), preserved drafts with explicit error codes (`"insert-failed"`, `"anchor-stale"`, `"format-failed"`) when `commit()` fails or returns `[]`, and guarded `toggleRecordMode()` against empty insertions.
- **Collaboration, stable anchors & minimal diffs**: Added `VoiceInsertionAnchor`, `VoiceAnchorStaleError`, `captureVoiceInsertionAnchor`, `mapVoiceInsertionAnchor`, and `resolveVoiceInsertionAnchor` (`src/transactions.ts`), mapped anchors across ProseMirror transactions in `src/note-editor.tsx` (preserving drafts for explicit `reanchor()` when peer edits delete the anchor block and clearing the anchor only after `dispatchVoice` succeeds), added optional `collabHistory` hooks + `VOICE_HISTORY_META_KEY`, switched `createNoteFormatTransaction` to minimal block-run diffs, and added a runnable 3-peer collaboration example (`examples/collab-three-peers.mjs`) and test suite (`test/collab-and-long-audio.test.mjs`).
- **External / long-audio voice provider**: Separated optional external/long-audio providers (`src/external-voice-provider.ts`, `createExternalVoiceProvider`, additive `VoiceLongAudioProgress` contract structurally compatible with `@phil8-li/open-local-voice-runtime` `createLongAudioSession`) from the built-in local ASR adapter (`src/local-voice-provider.ts`), keeping zero runtime dependency on sibling packages.
- **10,000-block document performance**:
  - `src/note-editor.tsx`: O(K) index-hinted `isSnapshotReplayable` with `WeakMap` memo, O(changed blocks) `hasStructuralBlockChange`, incremental `FormatPillLayer` updates, and lazy single-block `formatOpportunityExcerpt`.
  - `src/format-detector.ts`: Per-immutable-node `WeakMap` block analysis cache + additive `updateFormatOpportunities(prevDoc, prevOpportunities, transaction)` matching `detectFormatOpportunities` bit-for-bit.
  - `src/fast-justify.ts` & `src/fast-justify.css`: O(1) transaction dirty-range & single-block checks, incremental `DecorationSet` dirty-range patching (zero forced sync DOM reads on Enter/split), viewport+caret windowing above `largeDocBlockThreshold` (default 250 blocks), and `contain: layout style` for large docs (`data-one-large-doc="true"`).
  - Benchmark script: `node scripts/bench-long-doc.mjs --chrome` on a synthetic 10,000-block mixed document (100 tables, 500 code blocks, 1,000 voice blocks, 500 comment quotes with replies, 7,900 paragraphs).
- **Deterministic build output**: Explicit return union annotation on `formatVoiceLanguages` (`src/voice-mode.tsx`) keeps `dist/voice-mode.d.ts` byte-stable across fresh `npm run build` runs.

## Verification recorded (Linux x86_64, Node v24.23.0, Google Chrome 159.0.8154.112)

Commands run from the repository root:

```sh
npm run build
npm run check          # tsc --noEmit + 351/351 tests pass, 0 TextSelection warnings
npm run build:demo
npm run check:site
npm pack --dry-run
node scripts/aeo-gen.mjs --check
node scripts/aeo-audit.mjs
node examples/collab-three-peers.mjs
node scripts/bench-long-doc.mjs --chrome
```

- **Clean external consumers**: Verified installing the packed tarball into isolated temp directories both **without** optional UI peers (`./core`, `./react`, `./table-layout`, `./local-voice`) and **with** `@phil8-li/open-design-system`, `@phil8-li/open-icon-library`, and `@phil8-li/open-local-voice-runtime` (live `createLongAudioSession` -> `createExternalVoiceProvider` -> `useVoiceNote` -> ProseMirror insert & 1-step Undo, plus strict `tsc --noEmit --strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess`).
- **Python server static syntax check**: `python3 -m py_compile server/*.py` passed; runtime `server/test_server.py` skipped on Linux because `pydantic`, `numpy`, `fastapi`, `pytest`, `uv`, and Apple Silicon `mlx-audio`/`mlx-lm` are unavailable on this host.

## Pending Apple Silicon / Machine B verification

Run on macOS Apple Silicon (with `uv` and Python 3.12 installed):

```sh
uv sync --project server --group dev
uv run --project server pytest server/test_server.py -v
npm run voice:server
```

Also verify live microphone Web Speech API, Safari/iOS mobile posture, and WebGL2 Siri Wave visual playback on macOS/iOS devices.

## Next change

Check merged spans, duplicate table IDs, widths outside 24–2000 CSS pixels and disconnected panels. Reject a stale formatting proposal without changing the document.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Local Voice Runtime](https://github.com/phil8-li/open-local-voice-runtime) — Keep capture independent of the editor document and undo history.
