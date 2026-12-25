# AI Note Review

Reference application joining [`@phil8-li/open-resumable-chat-stream`](https://github.com/phil8-li/open-resumable-chat-stream) and [`@phil8-li/open-note-editor`](https://github.com/phil8-li/open-note-editor) (`./engine`, `./sync`).

A seeded assistant streams a 5-change edit plan over a resumable byte stream (rewrite a paragraph, insert a bullet list with streamed text, update a table cell, remove a block, move a section). Each change carries a source. A person previews changes live while they arrive, accepts or refuses any subset in any order, undoes and redoes accepted edits, requests a new change when a conflict appears, and reconciles with a concurrent peer editing online or offline.

## Install and run

Requires Node.js 24 or newer.

```sh
npm ci                                      # install exact locked dependencies
npm test                                    # scenarios, faults, and 6 invariant counts (< 60 s)
npm run stress -- --rounds 1000 --seed 1    # seeded invariant check at scale
npm start                                   # review page on http://127.0.0.1:4105
```

## Data flow

```text
Seeded assistant plan (5 changes + streamed text deltas)
  │  Frame<StreamEvent> (structured.delta, text.delta, task)
  ▼
open-resumable-chat-stream (readResumableFrames + longRunning + parseEvent)
  │  delivers ordered frames; suppresses duplicates; reconnects on breaks; resyncs on eviction
  ▼
open-note-editor/engine (createNoteProposal -> extendNoteProposal -> appendNoteProposalText -> finishNoteProposal)
  │  fingerprints against immutable baseDoc; document stays untouched while streaming
  ├──► previewNoteProposal(liveState, proposal) ──► Live preview pane (read-only)
  │
  ▼  User action: Accept / Accept all / Refuse / Undo / Redo / Request new
open-note-editor/engine (acceptNoteProposal / rejectNoteProposal) + ProseMirror history
  │  one transaction per proposal; re-grounded revisions live in per-slot proposals without overwriting other conflicts
  ▼
open-note-editor/sync (noteSyncPlugin + createNoteSync + persistent createNoteAuthority wrapper)
  │  queues offline edits, rebases on remote batches, converges with concurrent peer across restarts
  ▼
Two-phase durable store (same file store, atomic temp+rename per key):
  1. NoteSyncStorage commits note + pending steps at <key>/head FIRST (even offline via flush())
  2. <key>/review commits proposal, revisions, cursor, decisions, and applied operation IDs AFTER
  3. <key>/base stores the immutable base snapshot once; <key>/authority stores accepted sync batches
  On load, any crash between step 1 and step 2 is reconciled against the saved note.
```

## Who owns which state

| State | Owner | Notes |
| --- | --- | --- |
| Live note document & undo history | `EditorState` (`history`, `createNoteOperationLedger`, `noteSyncPlugin`) | Never mutated during streaming or on Refuse. Undo history is in-memory and resets on reload. |
| Proposal hunks & conflict fingerprints | `open-note-editor/engine` (`NoteProposal`) | Main proposal plus isolated per-slot re-grounded proposals; plain JSON in `<key>/review`. |
| Stream position & deduplication | `open-resumable-chat-stream` (`Cursor`) | Saved with proposal updates before `ack()`. |
| Per-hunk sources, applied IDs & UI summary | Host application (`<key>/review`, `<key>/base`) | Immutable base snapshot stored once under `<key>/base`; decisions under `<key>/review`. |
| Batch ordering across devices | Sync server (`<key>/authority`) | Wraps `createNoteAuthority` and persists accepted `NoteSyncBatch` commits across restarts. |

## What a real host still has to provide

- **Authentication and authorization** on both the stream endpoint (`resolve(stream)`) and the sync server (`pull`/`push`).
- **A database-backed sync authority** with log compaction and per-user access control (the demo wraps in-memory `createNoteAuthority` with a local JSON batch log).
- **A real model or agent backend** producing typed `structured.delta` / `text.delta` events.
- **Persistent browser storage** (such as IndexedDB) and a push notification channel (`sync.notify()`) for real-time peer updates.

## Faults exercised

| Fault | How it is injected | Observed behavior |
| --- | --- | --- |
| Byte cuts (`1byte`, `mid-utf8`, `random`) | `createMemoryTransport({ split })` | NDJSON decoder reassembles UTF-8 lines across arbitrary chunk boundaries. |
| Connection drop / early EOF | `disconnect`, `close` faults | `longRunning()` reconnects from `streamCursor`; `completion: "end"` never treats EOF as finished. |
| Duplicate & late events | `duplicate` fault + `replayOverlap` | Reader suppresses frames with `sequence <= afterSequence`; post-end calls apply zero frames. |
| Sequence gap (out-of-order) | `out-of-order` fault | Raises `SEQUENCE_GAP` without mutating proposal or note; reload resumes cleanly from saved cursor. |
| Replay window eviction | `replayWindowFrames` | Raises `ReplayWindowExpiredError`; `onResync` loads snapshot and continues seamlessly. |
| Stream cancel or failure | `end: "cancelled"`, `end: "failed"`, `cancelStream()` | Closes proposal as not acceptable; cut text cannot enter the note; user can start a new review. |
| Engine-rejected frame | Unknown block / `> 1,000,000` chars | Skips the unusable change, records the reason, advances cursor, and finishes the rest of the plan. |
| Mid-stream / crash / server restart | Storage snapshot after every write + process restart | Note commits before review metadata; crash between writes reconciles cleanly; authority batches survive restarts. |
| Peer concurrent edit (online/offline) | `peerSync.setOnline(false/true)` | Disjoint edits merge; overlapping edits stay conflicts; `Request new` re-grounds only that slot and never drops other conflicts. |
| Stale tab decision | Old `proposalId` sent to `/api/accept` | Server returns `409 Conflict` with fresh state; client refreshes and announces the change. |

## Keyboard & screen-reader behavior

- Use `Tab` / `Enter` / `Space` for all controls, `j`/`k` (or Arrow keys) to move between change cards, `a` to Accept, `r` to Refuse, `u` to Undo, and `Shift+U` to Redo.
- Cards update in place during streaming so keyboard focus and `Space` activation never drop during polls.
- One polite status region (`role="status" aria-live="polite"`) announces concise milestones (streaming started, proposal ready with counts, new conflicts, accepted, refused, undone, errors) instead of reading each streamed word.
