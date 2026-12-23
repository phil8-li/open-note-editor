# Open Note Editor handoff

The `/table-layout` export offers pure column counting, width planning, nested table lookup and an optional DOM measurement helper. It understands colspan and uses the content box.

## Start here

Read [requirements](REQUIREMENTS.md) and [architecture](ARCHITECTURE.md). Exercise `fitNoteTableColumns(content, availableWidth)` before changing the implementation.

An editor fits a merged-cell table into a narrow panel, undoes the operation and reopens it without losing marks or block IDs.

## Hardening summary (`feat/hardening-20261223`)

- **ProseMirror inline selection positions**: Fixed `blockContainer` TextSelection positions in `test/auto-format.test.mjs` (`3 .. doc.content.size - 3`) and verified zero `blockContainer` inline-content warnings across `npm run check` (`test/hardening-regressions.test.mjs`).
- **Local voice finalization race**: Added a synchronous `finalizing` guard and detached recorder handlers at entry to `transcribeFinal()` in `src/local-voice-provider.ts` so `recorder.stop()` throwing plus a late `onstop` can never double-upload or double-fire `onFinal`.
- **`useVoiceNote` isolation, remote cancellation & draft preservation**: Cleared `deletedRef` and `discardedRef` on `noteId` switches (blocking cross-note record/draft restores), preserved drafts with explicit error codes (`"insert-failed"`, `"anchor-stale"`, `"format-failed"`) when `commit()` fails or returns `[]`, handled remote `progress.state === "cancelled"` (and premature `onEnd`) by stopping timers, clearing active capture, and preventing cancelled draft insertion, and guarded `toggleRecordMode()` against empty insertions.
- **Collaboration, stable anchors & isolated undo**:
  - Added `VoiceInsertionAnchor`, `VoiceAnchorStaleError`, `captureVoiceInsertionAnchor`, `mapVoiceInsertionAnchor`, `resolveVoiceInsertionAnchor`, `dispatchWithCollabIsolation`, `finalizeCollabHistoryBoundary`, and `findAppliedBlockIds` (`src/transactions.ts`).
  - Stale anchors stay latched `valid: false` even if a peer later reuses the deleted block's ID, requiring explicit `reanchor()`.
  - `src/note-editor.tsx` checks actual document application (`view.state.doc !== docBefore` and `findAppliedBlockIds`) so filtered transactions never wipe drafts, isolates post-dispatch `isolateAfter`/`closeHistory` errors after blocks are committed so retries never duplicate blocks, and applies `collabHistory` isolation consistently across voice inserts, whole-note format, scoped/selection format, and transcript inserts.
  - Switched `createNoteFormatTransaction` to minimal block-run diffs and added a runnable 3-peer collaboration example (`examples/collab-three-peers.mjs`) and test suite (`test/collab-and-long-audio.test.mjs`).
- **External / long-audio voice provider**: Separated optional external/long-audio providers (`src/external-voice-provider.ts`, `createExternalVoiceProvider`, additive `VoiceLongAudioProgress` contract structurally compatible with `@phil8-li/open-local-voice-runtime` `createLongAudioSession`) from the built-in local ASR adapter (`src/local-voice-provider.ts`) with zero sibling runtime dependency. Preserves opaque `recordingId` exact string bytes (using `trim()` only to reject blank IDs and rejecting explicitly invalid `captureOptions.recordingId` rather than switching to first seen), latches terminal states (`failed`/`cancelled`/`completed`) before callbacks with post-callback `aborted`/`ended` rechecks, forwards remote `cancelled` to `onProgress` + `onEnd`, and runs bound `session.cancel()` + `conn.abort()`/`conn.cancel()` in independent try/catch blocks on both sync abort and late async `connect()` resolution.
- **10,000-block document performance**:
  - `src/format-detector.ts` & `src/note-editor.tsx`: O(K) index-hinted `WeakMap` `isSnapshotReplayable`, O(changed blocks) `hasStructuralBlockChange` and WeakMap-cached incremental `updateFormatOpportunities` (handling empty-`StepMap` attribute/mark steps in both standalone and mixed transactions), and lazy single-block `formatOpportunityExcerpt`.
  - `src/fast-justify.ts` & `src/fast-justify.css`: O(1) transaction dirty-range tracking (including empty-`StepMap` attribute/mark steps), incremental `DecorationSet` dirty-range patching deferred off the large-doc input-to-paint frame, debounced scroll windowing above `largeDocBlockThreshold` (default 250 blocks), and `contain: content; overflow-clip-margin: 32px;` on top-level `.bn-block-outer` for large docs (`data-one-large-doc="true"`).
  - Benchmark (`node scripts/bench-long-doc.mjs --chrome`) on a synthetic 10,000-block mixed document (100 6x5 tables, 500 16-line code blocks, 1,000 voice blocks, 500 nested comment quotes, 7,900 paragraphs; 62,435 DOM nodes) reports BOTH:
    - **Real mounted `BlockNoteEditor` + real CDP `Input.dispatchKeyEvent`** (BEFORE `86436b2` -> AFTER):
      - Real CDP typing (`N=100`): `keydown -> rAF + timer` paint estimate p50 `138.1 -> 36.4 ms`, p95 `160.5 -> 48.2 ms` (3.33x faster); Chrome `PerformanceEventTiming` `keydown` duration (`N=96`, per-event 8ms-quantized duration, not a page-level INP score) p50 `136 -> 40 ms`, **p95 `160 -> 56 ms` (misses `<= 50 ms`)**.
      - Real CDP `Enter` block-split (`N=25`, verified `30` real splits): `keydown -> rAF + timer` paint estimate p50 `832.4 -> 65.0 ms`, p95 `860.1 -> 77.5 ms` (11.1x faster); Chrome `PerformanceEventTiming` `keydown` duration (`N=24`) p50 `808 -> 64 ms`, **p95 `832 -> 80 ms` (misses `<= 50 ms`)**. Note: neither Chrome `EventTiming` `keydown` p95 meets `<= 50 ms` on 10,000 simultaneously mounted `@blocknote/core` blocks because `open-note-editor` JS hotspots now take `< 1 ms` while Blink C++ `Selection.collapse()` (~28% CPU), native `contenteditable` `textInput`, and `Layout`/`PrePaint`/`Paint` (~31% CPU) over the non-virtualized 62,435-node `contenteditable` tree account for the remaining latency.
    - **Programmatic ProseMirror `EditorView` dispatch proxy** (distinct from real keyboard/Enter EventTiming): `tr.insertText` p95 `51.6 -> 36.4 ms` (`N=100`), `tr.insert` block p95 `716.5 -> 57.2 ms` (`N=25`).
- **Deterministic build output**: Explicit return union annotation on `formatVoiceLanguages` (`src/voice-mode.tsx`) keeps `dist/voice-mode.d.ts` byte-stable across fresh `npm run build` runs.

## Verification recorded (Linux x86_64, Node v24.23.0, Google Chrome 159.0.8154.112)

Commands run from the repository root:

```sh
npm run build
npm run check          # tsc --noEmit + 358/358 tests pass, 0 TextSelection warnings
npm run build:demo
npm run check:site
npm pack --dry-run
node scripts/aeo-gen.mjs --check
node scripts/aeo-audit.mjs
node examples/collab-three-peers.mjs
node scripts/bench-long-doc.mjs --chrome
```

- **Clean external consumers**: Verified installing the packed tarball into isolated temp directories both **without** optional UI peers (`./core`, `./react`, `./table-layout`, `./local-voice`) and **with** the approved `@phil8-li/open-design-system` (`6f2f6f15`), `@phil8-li/open-icon-library` (`7a5bd004`), and `@phil8-li/open-local-voice-runtime` (`f1cfde55`) tarballs (live `createLongAudioSession` -> `createExternalVoiceProvider` -> `useVoiceNote` -> ProseMirror insert & 1-step Undo, plus strict `tsc --noEmit --strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess`).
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
