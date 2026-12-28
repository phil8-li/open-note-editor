# Phone note editing

The status describes the default editor and its public hooks. **Done** means the package implements the behavior, **partly** means the host must supply part of it, and **missing** means there is no built-in interaction. The owner column names the source file responsible for the behavior or the nearest integration point. Device behavior still needs testing.

## Protected blocks

Every block with `access == .readOnly` and all its descendants are protected automatically. A readable table still supports cell editing, and an image can normally be removed. To protect both kinds too, implement this optional method on `NotesHost`. It runs when the session opens a file or draft, including in `NotesFlow`.

```swift
@MainActor
func blockProtection(for key: NoteDocumentKey, in file: NoteFile) -> NoteBlockProtection {
    let lines = NoteEditorProjection(file: file).lines
    return NoteBlockProtection(ids: lines.compactMap { line in
        let access = line.block.access
        return access == .table || access == .media ? line.block.id : nil
    })
}
```

For a standalone editor, pass `blockProtection: .init(ids: ["chart", "summary"])` to `NoteDocumentSession` or assign `session.blockProtection`. An explicit set replaces the host's choices for that session. Read-only protection always applies. Use `protection: session.blockProtection` when building your own `NoteEditorProjection` or calling `NoteOperationEngine.apply` directly.

Backspace stops at a protected boundary. Deletion, cut, paste and replacement across a protected line are refused in full. The selection stays available for Copy. Protected text still renders as text. The editor announces `NotesStrings.protectedBlock` when it refuses an edit. A host handling dictation or its own commands can use the same message for `NoteOperationError.Code.protectedBlock`.

Ordinary edits beside a protected block still support undo and redo. Changing the protection set or introducing a new protected root starts a fresh history so an older snapshot cannot overwrite it. [Limits and errors](LIMITS.md#known-limits)

## Editing tools

| Status | Requirement and current behavior | Owner |
| --- | --- | --- |
| Partly | A single tap in editable body text places the caret and brings up the tools with the keyboard. Hide the strip while reading, editing the title or viewing a read-only note. A host can install an accessory before focus. The default bottom bar also appears while reading. | `NoteTextEditor.swift`, `NoteDetailView.swift` |
| Partly | Order the scrolling row from leading to trailing as block type, Ask, Photo, Voice, Bold, Italic, Format, Link, Undo, More. Omit unavailable actions. The default bar groups several of these under Insert and Format. | `NotesCommands.swift`, `NotesChrome.swift` |
| Missing | Show the current block type on the first key. Offer Insert on an empty line and conversion on a populated line. In a list, follow the list key with Outdent and Indent, then Ask and the text tools. | `NotesCommands.swift` |
| Missing | On range selection, scroll the same row until Bold leads. Keep earlier tools reachable. Return to the block key when the range collapses. Leave the selection, native edit menu and accessibility focus intact. | `NotesChrome.swift` |
| Done | Keep Hide keyboard fixed at the trailing edge, outside the scrolling tools, while the software keyboard is visible. | `NotesChrome.swift`, `NoteDetailView.swift` |
| Missing | With a hardware keyboard, pin Done in place of Hide keyboard. Escape closes the active panel before ending editing. | `NoteDetailView.swift`, `NoteTextEditor.swift` |
| Partly | Bold and Italic act on selected text or the next input. Expose mixed state. Format should replace the keyboard with underline, strike, code, text color, highlight and alignment controls. The default format panel opens above the bar. | `NoteEditing.swift`, `NoteTextEditor.swift`, `NotesCommands.swift` |
| Missing | Grow the conversion menu from the block key with the keyboard up. Show safe paragraph, heading, list and quote choices, then insert below and delete. Preserve identity, nested content, links and comment anchors. | `NoteDetailView.swift`, `NoteEditing.swift` |
| Missing | Holding a block margin while reading should lift that block and open actions for conversion, comment, selection, copying a link, duplication, asking, moving and deletion. Keep native text selection inside the text. | `NoteTextEditor.swift` |
| Missing | Show a six-dot handle beside the active block where space permits. Tap for the same actions or drag to a visible insertion point. Cancel restores order. Always offer move up and down without dragging. | `NoteTextEditor.swift`, `NoteOperations.swift` |
| Done | Return in the title moves focus to the body without adding a title line break. | `NoteTextEditor.swift`, `NoteDetailView.swift` |

## Panels, creation and review

| Status | Requirement and current behavior | Owner |
| --- | --- | --- |
| Partly | Swap one panel at a time with the keyboard at its current height. Keep the strip and caret visible. The host can supply a replacement input view and size it for the current window. The default panels do not share this layout. | `NoteTextEditor.swift`, `NoteDetailView.swift` |
| Partly | On apply, cancel, Escape or completed swipe dismissal, return to the previous focus and range or the new insertion point. A canceled dismissal keeps panel focus. Public hooks support restoration. Individual panels must call them. | `NoteTextEditor.swift`, `NoteEditorProjection.swift` |
| Done | Open a new note directly without a form or required title. | `NotesCollectionView.swift` |
| Missing | Focus the body immediately. Keep an untouched draft local and discard it on exit or picker cancellation. Create once on the first committed content, reusing the request ID on retry. The default flow creates the empty record before opening. | `NotesLibraryModel.swift`, `NotesFlow.swift` |
| Missing | Ask in a sheet over the note. Show the selected passage or name the note in scope. Send only on confirmation. Preserve an unsent question on dismissal. Offer insertion below for an answer and a comparison for a rewrite. Apply only on approval as one undo step, then reveal the result. Formatting review and block insertion exist separately. | `NoteDetailView.swift`, `NoteReviews.swift`, `NoteDocumentSession.swift` |
| Partly | Follow the keyboard through interactive dismissal. Reverse interrupted transitions, avoid replay on size changes and use a short fade with reduced motion. The text view supports interactive dismissal. Custom panels own their transitions. | `NoteTextEditor.swift`, `NotesChrome.swift` |
| Missing | Use light feedback when a block lifts or a move completes and distinct feedback for a failed write. Avoid vibration for typing, scrolling or canceled gestures. Do not double system feedback. | `NoteTextEditor.swift`, `NotesFeedbackBanner.swift` |
| Partly | Support larger type, mirrored layouts, increased contrast, reduced transparency and labeled controls with spoken state. Keep targets at least 44 points square. Offer keyboard and screen reader alternatives to gestures. The editor has scalable text, shortcuts and custom checkbox and table actions. Block actions and complete keyboard navigation are missing. | `NoteTextRendering.swift`, `NoteTextEditor.swift`, `NotesChrome.swift` |

## Standalone editor

Keep one `NoteEditorCommands` instance per mounted editor. Pass it as `commands:` to `NoteTextEditor`, along with a stable `inputAccessoryView:` if needed. Use `onResponderChange:` for window attachment and detachment. Keep only a weak reference to the supplied view. Leave its delegate and text storage to the package.

1. Use `perform(_:)` for editing commands. Use `focus()` and `resignFocus()` for the body. Check `responder?.isFirstResponder` when deciding whether to transfer focus.
2. Call `captureSelection()` before presenting a panel. Wait for composition to settle if necessary. A valid bookmark for an empty document has a nil logical selection.
3. Use `setInputView(_:)` to swap in a keyboard panel and pass nil to return to typing. For a sheet, restore after dismissal when the editor can take focus.
4. Call `restoreSelection(_:)` on cancel. After a confirmed change, pass the new logical target and the value of `session.revision` immediately after the edit to `restoreSelection(_:afterEdit:revision:)`. Keep the result available if restoration fails and ask for a new target. Never guess a nearby insertion point.
