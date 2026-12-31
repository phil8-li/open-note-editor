# API

What each entry is for, and the contract of the editor. The engine, sync and voice have their own pages: [ENGINE.md](ENGINE.md), [SYNC.md](SYNC.md), [VOICE.md](VOICE.md). Every public name, with the entries that have it, is in [EXPORTS.md](EXPORTS.md).

## Entries

`package.json` has 35 entries: 22 with JavaScript, 12 stylesheets, and `./package.json`.

| Entry | Names | Use | Needs |
| --- | ---: | --- | --- |
| `.` | 133 | `NoteEditor` with its interface, voice panel, hooks | React 19, both UI packages |
| `./react` | 184 | Your BlockNote interface: `NoteEditorSurface`, `NoteEditorBody`, `useCreateNoteEditor`, `useVoiceNote`, `useDictationDraft`, and all animations | React 19 |
| `./comments` | 8 | [Anchored comments](COMMENTS.md), mentions, margin layout and thread cards | React 19, icon library and design tokens |
| `./toolbar` | 1 | `NoteFormattingToolbarController` for a custom surface | React 19, Open Icon Library |
| `./engine` | 36 | Notes without a page: operations, proposals that are approved once, provenance, versions, search | |
| `./sync` | 8 | Offline edits and several devices | |
| `./core` | 146 | Format checks, format and voice transactions, transcript formatter, suggestions, Fast-justify | |
| `./local-voice` | 9 | Client of the local speech server | |
| `./browser-speech` | 1 | `browserDictation` | A browser |
| `./format-detector` | 6 | Suggestions: `ordinal-steps`, `parallel-list`, `dense-paragraph`, `section-heading` | |
| `./fast-justify` | 19 | Line breaking for English, Chinese and mixed text | |
| `./table-layout` | 8 | Column count and widths of a table, with merged cells | |
| `./library` | 10 | [Folders, cards and moves](#folders-and-note-cards) | React 19 |
| `./mobile-posture` | 18 | Phone and foldable layouts, on-screen keyboard | React 19 |
| `./transitions` | 12 | Runs one of the format animations | A browser |
| `./siri-wave`, `./gemini`, `./blueprint`, `./ink` | 27, 16, 16, 6 | One animation alone | A browser |
| `./siri`, `./waves` | 11, 21 | Old names. Both run `siri-wave` | A browser |
| `./content-transform` | 45 | The shared parts of the animations | A browser |

Stylesheets: `./style.css` for the editor and `./comments.css` for optional comment cards and highlights. Alone, if you use only that part: `./toolbar.css`, `./fast-justify.css`, `./siri-wave.css`, `./gemini.css`, `./blueprint.css`, `./ink.css`, `./siri.css`, `./waves.css`, `./mobile-glass.css`, `./library.css`.

`.`, `./react`, `./toolbar` and `./comments` start with `"use client"`. Import `./mobile-posture` from a client component of yours. Every entry can be imported on a server; those that need a browser use it only when you call them.

## Folders and note cards

Use `./library` without loading the editor. Import the design tokens before `./library.css`, or supply those CSS properties yourself. Set `dark` on `html` for the dark palette.

```tsx
import "@phil8-li/open-design-system/css/palette.css"
import "@phil8-li/open-design-system/css/tokens.css"
import "@phil8-li/open-note-editor/library.css"
import { Folder, FolderRow, NoteCard, NoteLibrary, type MoveNote } from "@phil8-li/open-note-editor/library"

function Reading({ save }: { save: MoveNote }) {
  return <NoteLibrary onMoveNote={save}>
    <FolderRow><Folder folderId="books" name="Reading" count={2} /></FolderRow>
    <NoteCard noteId="coast" title="Travel" excerpt="Read on the train." date="Monday" />
  </NoteLibrary>
}
```

- **Display only:** omit `NoteLibrary` and the ids. `Folder` shows zero to three sheets from `count`. Its `state` is `closed` (default), `open` or `receiving`; `size` is 144, 120 or 88. `onOpen` adds a button; `action` is a separate slot for a named control. `FolderRow` wraps from 768 px of container width. Below that it scrolls one row of 88 px folders unless you give a size. Match `--folder-gutter-start` and `--folder-gutter-end` to the parent padding (28 px by default).
- **Cards:** supply plain `title`, `excerpt` and `date` strings, an optional `thumbnail` node, and `onOpen` to make the card a button. `untitled` and `empty` replace the fallback labels. The card never reads a document or chooses a date format.
- **Moving:** give each mounted card and folder a unique, stable id inside one `NoteLibrary`. Drag, press M on a focused card, or use its menu. Enter picks the focused folder and Escape cancels. Set `moveLabel` and `cancelLabel` on `NoteLibrary` to translate the menu. For your own menu, call `const move = useMoveNote()` while rendering a child and `move?.(noteId, folderId)` in the handler. It reports whether a move started, not whether the save finished.
- **Persistence:** `onMoveNote(noteId, folderId)` runs on release. A folder's `onDropNote` overrides it. Return `void` or `true` on success, `false` on failure, or a promise of those results. Keep the original data until saved. A throw, rejection or `false` stops the animation; report errors and update the list yourself. No storage, permissions or network calls are included.
- **Motion:** optionally override `motion` in milliseconds on `Folder`: `hinge: 240`, `lift: 240`, `close: 180`, `flight: 320`, `receipt: 150`, `reveal: 250`. Reduced motion dissolves the fixed poses without flying or compressing. `folderGeometry`, `folderLipY`, `flightProgress` and `folderFlightFrame` expose the calculations for custom overlays.

Run `npm run demo` and open `/library.html` for the [working example](../examples/library.tsx). Keep your save callback and list rendering. Delete the drag payload, target registry, move dialog, keyboard shortcut, flight overlay and animation timers from the host.

## NoteEditor

| Prop | Type, default | Contract |
| --- | --- | --- |
| `noteId` | string, required | The identity of the note. A new value opens another note: new content, new undo history, and open format and voice work is stopped. |
| `initialBlocks` or `initialMarkdown` | blocks, or text | The first content of this `noteId`. A later change of the prop alone does nothing. Unknown blocks are kept. |
| `label` | string, `"Note"` | The accessible name |
| `editable` | boolean, `true` | `false` gives a reader. It is no access control. A change makes a new `prosemirrorView`, so read the view from `editorRef` each time. |
| `theme` | `"light"` or `"dark"`, `"light"` | The theme of the text area. Set the class `dark` on `<html>` too. |
| `onChange` | `(snapshot) => void` | After each change: `{ blocks, markdown, voiceRecords? }`. Both contents are computed when you read them. |
| `editorRef` | ref | The live BlockNote editor. `editorRef.current.prosemirrorView` is the ProseMirror view. |
| `extensions` | BlockNote extensions | Your ProseMirror plugins. Wrap them with `createExtension` from `@blocknote/core`. Read at mount. An extension that owns the content must be used without initial content. |
| `uploadFile` | `(file, blockId?) => Promise<string or update>` | Stores a file that the person pastes, drops or picks, and returns its address. Check type and size in it. Without it the editor takes no files and says so. When it fails, the person reads that, and the empty block stays for another try. Give it at mount. |
| `windowing` | `"auto"` or `"off"`, `"auto"` | Above 2,000 top-level blocks or 2,000 rows in a table, mount content near the viewport and selection. Keep connected rowspans together. Read at mount. |
| `requestFormat` | `(sources, signal, context?) => Promise<unknown>` | Turns on formatting. [How it is checked](../INTEGRATION.md#ai-formatting). `context.scope` is `note`, `block` or `selection`. |
| `onFormatOutcomes` | Optional callback | Receives each block’s `hunkId`, `blockId` and [outcome](ENGINE.md#approve-once) after a format commits or all edits are skipped. |
| `formatReviewMode` | `"inline"` or `"dialog"`, `"inline"` | Apply at once with "Undo", or show a preview first |
| `formatTransition` | `"siri-wave"`, `"gemini"`, `"blueprint"`, `"ink"`; `"siri-wave"` | The animation of a format (`ink` is 520 ms forward / 440 ms reverse, monochrome brush front; `"siri"` and `"waves"` alias `"siri-wave"`; unknown names fall back to `"siri-wave"`). Loaded lazily when used. With reduced motion, each is a cross-fade of 160 ms. |
| `formatHandleRef`, `onCanReplayChange` | ref, callback | `format()`, `replayLastTransition()`, `undoFormat()`, `canReplay` |
| `textJustify` | `"fast-justify"`, `"native-justify"`, `"left"`; `"fast-justify"` | Paragraph lines. Below 34 em of width the text is left aligned. |
| `dictation`, `voice`, `voiceCapture`, `formatVoice`, `voiceServerUrl`, `voiceSamples`, `voiceLanding` | see [VOICE.md](VOICE.md) | Speech |
| `initialVoiceRecords`, `onVoiceRecordSave`, `voiceHandleRef` | records, callback, ref | Saved transcripts, and control from code |
| `collabHistory` | hooks | Your own undo, for a host whose history is not ProseMirror's |
| `onComment` | `() => void` | Adds Comment and Mod+Alt+M for selected text on desktop. Read the selection from `editorRef.current` in the callback. The host opens and saves comments. |
| `toolbarItems` | React nodes | On desktop, host controls follow Format when present. Comment comes last. Below 720 px of visible editor width, alignment and host controls move into More. Supply labelled buttons. More gives them the menu item role and includes them in Up and Down navigation. |

**Keyboard.** Mod is Command on a Mac, else Control. Mod+/ opens the block menu, Mod+Shift+Up and Down move a block, Mod+D duplicates it, Mod+Enter toggles a to-do, Tab and Shift+Tab nest, F10 or Alt+F10 focuses the toolbar. Left and Right move between buttons, Home and End jump to the first and last. Escape closes an open menu first. With `requestFormat`, Mod+Shift+F formats the selection and Mod+Shift+Enter the note.

**A long note** has some differences while its window is on. A format of the whole note has no animation and no replay. Printing has all blocks up to 10,000, above that only those in the page. The browser's own search sees only the blocks in the page: use `findNoteText`.

### Selection toolbar in a custom surface

Install Open Icon Library for `./toolbar`. Import `./toolbar.css` to style the bar, menus, link form and tooltips without an editor wrapper or Open Design System. Keep your own editor styles. If you already load `./style.css`, it includes the toolbar styles.

Disable the default formatting toolbar so only one bar appears. Read the live selection before moving focus to the comment field.

If the text column is narrower than its pane, pass the pane element as `boundary?: HTMLElement | null` to `NoteFormattingToolbarController`. The bar uses the part visible inside the viewport and clipping ancestors to choose its layout and stay inside the pane. A 640 px column in a fully visible 1100 px pane gets the wide desktop bar. Omit `boundary` or pass `null` to keep the default editor bounds.

```tsx
import "@phil8-li/open-note-editor/toolbar.css"
import { NoteEditorSurface, useCreateNoteEditor } from "@phil8-li/open-note-editor/react"
import { NoteFormattingToolbarController } from "@phil8-li/open-note-editor/toolbar"

export function WritingArea({ comment, pane }: { comment: (from: number, to: number) => void, pane?: HTMLElement | null }) {
  const editor = useCreateNoteEditor()
  return (
    <NoteEditorSurface editor={editor} formattingToolbar={false}>
      <NoteFormattingToolbarController boundary={pane} onComment={() => {
        const { from, to } = editor.prosemirrorState.selection
        comment(from, to)
      }} />
    </NoteEditorSurface>
  )
}
```

The stylesheet follows the surface theme and has defaults for missing tokens. Set `--popover`, `--popover-foreground`, `--border`, `--ring` and `--radius-3xl` on a common ancestor of the editor and its portal, such as `:root`, to match your app.

The bar hides when focus leaves the editor, toolbar and its menus. It returns when the editor regains focus if the selection still qualifies. The host draws and clears the draft highlight.

The link form shows a URL only when all selected text shares it. Clear that URL and press Enter to unlink the selection. For mixed links or a mix of linked and plain text, the field opens empty. Pressing Enter leaves the links alone. Type a URL to link the whole selection or choose Remove link to unlink it. If part of the selection excludes links, such as code, applying a URL leaves the whole selection unchanged. The link button and Mod+K are disabled for a multi-cell selection.

## ./core

| Function | Contract |
| --- | --- |
| `noteFormatSources(doc)`, `noteSelectionFormatSources(doc, from, to)` | The text that a model may see, with block ids |
| `localHeadingPlan(sources, selected?)` | Offline level 2 heading suggestions. Supply all eligible sources in order and an optional set of selected block IDs. An empty set selects none. Only suggested blocks appear in the plan. |
| `proposeNoteFormat(sources, run)` | Calls your model once and returns a checked plan. Throws a sentence for the person. |
| `readNoteFormatSources(value)`, `readNoteFormatPlan(value, sources)` | The checks alone, for untrusted JSON |
| `createNoteFormatTransaction(state, snapshot, plan)` | Formats the whole note. The note must not have changed since `snapshot`. |
| `createScopedNoteFormatTransaction(state, snapshot, blockIds, plan)`, `createSelectionNoteFormatTransaction(state, snapshot, from, to, plan)` | Format some blocks. Only these blocks must not have changed. |
| `detectFormatOpportunities(doc)` | Blocks that look like steps, lists, headings or long paragraphs, found without a model |
| `captureVoiceInsertionAnchor`, `mapVoiceInsertionAnchor`, `resolveVoiceInsertionAnchor` | The place of a voice note while others edit |
| `dispatchWithCollabIsolation` | Dispatches, and says if the document really changed |

For a local preview, show the suggested blocks before applying them. Pass only approved IDs and their matching plan entries to `createScopedNoteFormatTransaction` with the original snapshot. The next source can give context without being selected. The helper sends no text and preserves the original spacing and punctuation.

A builder returns `null` when nothing would change. Voice builders: [VOICE.md](VOICE.md#insert-from-code).

## ./table-layout

`fitNoteTableColumns(content, availableWidth)` gives one equal width for each column. It throws a sentence for the person when a column would be under 24 or over 2,000 px, or when there are more than 50 columns. `noteTableColumnCount` understands merged cells. `measureNoteTableFit(element, content)` reads the content width of the page element. `uniqueNoteTable(blocks, id)` returns null when the id is missing or is there twice. These functions change nothing and give no right to edit.

```js
import { fitNoteTableColumns } from "@phil8-li/open-note-editor/table-layout"

const table = { rows: [{ cells: ["Name", { type: "tableCell", props: { colspan: 2 }, content: "Dates" }] }] }
console.log(fitNoteTableColumns(table, 600))
```

```text
[ 200, 200, 200 ]
```

## ./fast-justify

It breaks the lines of a whole paragraph together, so that the spaces stay even. It knows three kinds of text: Latin, Chinese, and mixed. In the editor it only adds decorations: the text, the caret and undo do not change. For your own page:

```tsx
import "@phil8-li/open-note-editor/fast-justify.css"
import { applyFastJustify } from "@phil8-li/open-note-editor/fast-justify"

export function JustifiedArticle({ children }: { children: React.ReactNode }) {
  return <article ref={element => { const text = applyFastJustify(element!); return () => text.destroy() }}>{children}</article>
}
```

## ./mobile-posture

`useDevicePosture()` answers `iphone-18-pro`, `duo-closed`, `duo-open` or `desktop`, and writes it to `<html data-device-posture>`. The names describe sizes of 402 × 874, 466 × 678 and 890 × 626 points, not a check of the device. `useVisualKeyboard()` writes the height of the on-screen keyboard to `--mobile-keyboard-inset`. `useScrollMinimize()` says when a bar at the bottom can shrink. `hydratePostureFromQuery()` reads `?posture=…` for previews. `./mobile-glass.css` has styles for floating controls. No real phone was tested.

## What stays the same

Entries, names, props and the JSON of a note keep working in minor versions. New parameters are optional and last. A test compares every name with version 0.2.0.
