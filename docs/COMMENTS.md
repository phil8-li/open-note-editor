# Comments

Use `./comments` with either React editor. The host supplies people, permission checks, storage and assistant replies. Keep the thread records beside the note. A comment only adds decorations to the view. Typing, sending and resolving leave the document and Undo untouched.

## Mount

Install the UI peers from the [README](../README.md#install). Load the design tokens, editor styles and then `./comments.css`. Use one controller per mounted editor. Key the mounted editor and comments by note id. To resume drafts after switching notes, supply a separate draft store for each note.

```tsx
import { useState } from "react"
import { NoteEditor } from "@phil8-li/open-note-editor"
import { createNoteComments, NoteComments, type NoteCommentOptions, type NoteCommentThread } from "@phil8-li/open-note-editor/comments"
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/style.css"
import "@phil8-li/open-note-editor/comments.css"

export function Review({ threads, ...options }: NoteCommentOptions & { threads: NoteCommentThread[] }) {
  const [controller] = useState(createNoteComments)
  const [margin, setMargin] = useState<HTMLElement | null>(null)
  return <>
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) clamp(0px, 100% - 640px, 340px)" }}>
      <NoteEditor noteId="draft" extensions={[controller.extension]} onComment={controller.start}
        initialBlocks={[{ id: "a", type: "paragraph", content: "Read this line." }]} />
      <aside ref={setMargin} aria-label="Comments" />
    </div>
    <NoteComments controller={controller} margin={margin} threads={threads} {...options} />
  </>
}
```

For `./react`, pass the extension when you create the editor. Keep the same sibling `NoteComments`. A read-only surface can use the shortcut or a host button that calls `controller.start()`.

```tsx
import { NoteEditorSurface, useCreateNoteEditor } from "@phil8-li/open-note-editor/react"
import type { NoteCommentsController } from "@phil8-li/open-note-editor/comments"

export function Body({ controller }: { controller: NoteCommentsController }) {
  const editor = useCreateNoteEditor({ extensions: [controller.extension] })
  return <NoteEditorSurface editor={editor} editable={false} />
}
```

Choose **Comment** in the selection toolbar, press **Mod+Alt+M** (Command+Option+M on Mac, Ctrl+Alt+M elsewhere) or call `controller.start()`. With a text selection this starts a comment. With a caret in a highlight this opens the shortest visible thread, even without permission to comment. You can also click a highlight or call `controller.activate(id)`. Starting with a selection resumes an unfinished new comment. Opening another thread keeps the unfinished draft on its own card. An empty draft can be replaced. Escape and `controller.close()` restore the mapped selection. If the host removes the active thread, focus returns to the editor only when the card had focus.

A viewer with `capabilities.comment` can comment in a read-only note. `start()` returns false if it cannot act, including during composition. Disconnecting hides the old state and defers the reset until composition ends.

A right margin of at least 340 CSS pixels holds 320-pixel cards. Keep the margin in the same scrolling container as the text. With less room or no margin, the active card floats by the selection and scrolls within the visual viewport. A popover has a Close button even in read-only mode. Existing threads in the margin omit it. Supply the threads you want visible. Resolved threads have no resting highlight. A host list can open detached and resolved items by id.

## Versioned storage format

A `NoteCommentThread` has a stable string `id`, a nullable `range`, a boolean `resolved` and ordered `comments`. Store the complete `NoteCommentRange` beside the note. A selection of the second “cat” in “cat / cat” gives this record.

```json
{
  "version": 1,
  "start": { "blockId": "a", "offset": 6 },
  "end": { "blockId": "a", "offset": 9 },
  "quote": "cat",
  "fingerprint": "71376052213718ade5cb6d630005bc25"
}
```

Offsets count ProseMirror content units from the start of each block, end exclusive. Text uses UTF-16 units. The full `quote` uses LF for block boundaries and hard breaks, and U+FFFC for every other inline atom.

For `fingerprint`, take the entire inline text of the start block, ignoring marks and child blocks. Use LF (U+000A) for a hard break and U+FFFC for any other inline atom. If the end block differs, append one LF and the entire inline text of the end block. Include no intervening blocks, ids or extra separators. Without trimming or normalizing, encode as UTF-8, compute SHA-256 and keep the first 32 lowercase hexadecimal characters.

On load, `detached: true`, a null range or a missing block means detached. Attachment requires unique endpoint ids, the matching fingerprint and the exact quote at the stored offsets. All other cases are changed. The editor never searches for a match.

## Saving a snapshot

Call `controller.savedRanges(doc)` synchronously with the snapshot, using the same `controller.view.state.doc` object. A stale document returns an empty array. Merge the returned `{ id, range }` updates into the threads, save both together and pass the updated threads back. Include resolved threads. Send one snapshot at a time and pass the acknowledged ranges back before taking the next snapshot. A late acknowledgement preserves edits made during the save. Even an edit after the quote can change its fingerprint. The call also updates the new draft in its store.

Live highlights follow edits, including splits, joins and moves. Deleting a block saves its old range with `detached: true`. Editing the quote marks it changed and produces no update. Only undo or redo can restore a locally lost highlight. For a deleted paragraph the history transaction must bring back a missing id. Local history must restore the original content fragment, while collaborative undo may reconstruct it. Saving a restored range clears the flag. Read positions and status from `controller.getSnapshot()?.anchors.get(id)` or subscribe with `controller.subscribe(listener)`.

Incoming ranges never displace a live highlight. When loading another saved document, change the optional `revision` prop to retry unresolved ranges without local history. The document and ranges may arrive in either order.

## Drafts

Escape, Close and switching threads keep nonblank text and mentions. The closed card shows **Draft**. Open it to continue, or choose **Discard** to clear it. On narrow screens use the comment shortcut with a selection or call `controller.resumeDraft()` to reopen a new draft. An empty draft just closes. A rejected send keeps the text and offers a retry.

The default store lives on the controller. The optional `drafts` prop accepts a synchronous `NoteCommentDraftStore` with `get(id)` and `set(id, value)`. Reserve `"new"` for the new comment, whose value includes its `range`. Replies use the thread id. A value of `undefined` clears that draft. Keep the store outside the keyed component to survive a note switch. The [demo](../examples/demo-comments.tsx) uses one map per note.

For a page-level comment, render `NoteCommentComposer` with `mentions`, a controlled `draft`, `change(nextDraft)`, `send()`, `pending` and optional `labels`. The host owns the submit action and clears the draft after success.

## Records and actions

- A `NoteCommentEntry` has a unique string `id`, an `author` (or `null` for a deleted account), ISO `createdAt`, plain `body` and optional `mentions`, `state` and `suggestion: { text }`. Each person has `id`, `name`, and `kind` of `person` or `assistant`. Add an optional React `avatar` at render time and leave it out of JSON.
- The draft contains plain text and optional sorted, nonoverlapping mention spans. Persist both. Each span includes the @ and excludes the following space. Use the supplied id to look up the recipient on your server. Editing a name turns it back into text. The pure `commentParts(draft)` function returns text runs, with an id on mentioned runs. No HTML parsing is involved.

```js
import { commentParts } from "@phil8-li/open-note-editor/comments"
const draft = { body: "🙂 @林 看看", mentions: [{ start: 3, end: 5, id: "p" }] }
console.log(JSON.stringify(commentParts(draft)))
```

```text
[{"text":"🙂 "},{"text":"@林","id":"p"},{"text":" 看看"}]
```

Provide `mentions`, `capabilities`, `create(range, draft)` and `reply(threadId, draft)`. Return the new id from create to open that thread when it arrives. Update the controlled array after each success. Callbacks may be asynchronous. A rejection leaves the draft and offers Try again. Deduplicate retries and check permission on your server.

| Capability | Actions |
| --- | --- |
| `comment` | Create, reply, `stop(entry)` while working and `retry(entry)` for failed, stopped or idle entries |
| `resolve` | `resolve(threadId)`, `reopen(threadId)` |
| `delete` | `delete(entry)` uses the entry’s `canDelete` when set, including an explicit `false` |
| `applySuggestion` | `applySuggestion(threadId, entry)` when the quote still matches |

Capabilities default to false. Supply callbacks for supported actions. Append the assistant as another entry in the thread. Use `sending` for submission and `working` for a reply in progress. A `failed` entry can include a short, localized `reason` and offers Try again. Both `stopped` and `idle` (never started) offer Ask again. Clear the state on success.

In the [demo](../examples/demo-comments.tsx), open “horizontal rhythm” in Editorial essay to try Replace and Undo. Open “Open questions” to retry a failed reply. Choose Assistant from the @ menu to get a simulated reply in the same thread.

Replace calls the host. Recheck the live range and quote before applying a checked operation. Return `false` or reject if the edit was not applied. The card displays an error and offers a retry. Actions track pending work independently so Stop stays available during a send.

For a compact host sheet, use `NoteCommentCard` with the same options, `thread`, its current `status` (`attached`, `changed` or `detached`) and `onClose`. For a new thread pass `composing` and an empty thread with the selected range. To use decorations without the desktop layer, call `controller.connect(threads, canComment)` after mount and on host updates, run its returned cleanup if present and call `controller.disconnect()` on unmount. The snapshot supplies `active`, the open `draft` and a closed `parked` draft. Read the mapped selection with `controller.draftRange()` when sending. Key your composer by `draft.id` and pass a third argument to `connect` that focuses an unfinished draft and returns true when it does so. The optional fourth and fifth arguments are the revision and draft store. Set `--one-comment-mark` to change the highlight color. Override strings (including `draft` and `discard`) or the relative time formatter through `labels` on either component. The `reply` template defaults to “Reply to {name}” and uses the first author’s name or `deletedAccount`. See [limits](LIMITS.md#comments).
