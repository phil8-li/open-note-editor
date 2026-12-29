# Comments

Use `./comments` with either React editor. The host supplies people, permission checks, storage and assistant replies. Keep the thread records beside the note. A comment only adds decorations to the view. Typing, sending and resolving leave the document and Undo untouched.

## Mount

Install the UI peers from the [README](../README.md#install). Load the design tokens, editor styles and then `./comments.css`. Use one controller per mounted editor. Key this component by note id to reset drafts and bookmarks when switching notes.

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

Choose **Comment** in the selection toolbar, press **Mod+Alt+M** (Command+Option+M on Mac, Ctrl+Alt+M elsewhere) or call `controller.start()`. With a text selection this starts a comment. With a caret in a highlight this opens the shortest visible thread, even without permission to comment. You can also click a highlight or call `controller.activate(id)`. All of these actions return to an unfinished comment and restore its mapped selection. An empty draft can be replaced. Escape and `controller.close()` restore the mapped selection. If the host removes the active thread, focus returns to the editor only when the card had focus.

A viewer with `capabilities.comment` can comment in a read-only note. `start()` returns false if it cannot act, including during composition. Disconnecting hides the old state and defers the reset until composition ends.

A right margin of at least 340 CSS pixels holds 320-pixel cards. Keep the margin in the same scrolling container as the text. With less room or no margin, the active card floats by the selection and scrolls within the visual viewport. Supply the threads you want visible. Resolved threads have no resting highlight. A host list can open detached and resolved items by id.

## Records and actions

- A `NoteCommentThread` has a stable string `id`, a nullable `range`, a boolean `resolved` and ordered `comments`. A range holds `start` and `end` points with `blockId` and ProseMirror `offset`, plus the exact `quote`. End is exclusive. Text uses UTF-16 offsets. Block breaks and hard breaks read as newlines. Other inline leaves count as one object replacement character.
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

Replace calls the host. Recheck the current range and quote before applying a checked operation. Read mapped positions from `controller.getSnapshot()?.anchors.get(id)` and persist updated ranges beside the corresponding note revision. A host can subscribe with `controller.subscribe(listener)`.

For a compact host sheet, use `NoteCommentCard` with the same options, `thread`, its current `status` (`attached`, `changed` or `detached`) and `onClose`. For a new thread pass `composing` and an empty thread with the selected range. To use decorations without the desktop layer, call `controller.connect(threads, canComment)` after mount and on host updates, run its returned cleanup if present and call `controller.disconnect()` on unmount. The snapshot supplies `active` and `draft`. Key your composer by `draft.id` and pass a third argument to `connect` that focuses an unfinished draft and returns true when it does so. Override strings or the relative time formatter through `labels` on either component. The `reply` template defaults to “Reply to {name}” and uses the first author’s name or `deletedAccount`. See [limits](LIMITS.md#comments).
