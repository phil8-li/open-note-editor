# Phone note editing

The behavior of the default editor and its public hooks. Device behavior still needs testing.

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

The editor refuses attachments at a protected caret before upload. If protection starts during upload, the editor inserts the file after the outermost protected block. Format skips blocks with protected descendants so a split cannot move them.

Ordinary edits beside a protected block still support undo and redo. Changing the protection set or introducing a new protected root starts a fresh history so an older snapshot cannot overwrite it. [Limits and errors](LIMITS.md#known-limits)

## What the default editor does

- The bottom bar appears while reading and while editing. It groups its actions under Insert and Format. Hide keyboard stays at the trailing edge while the software keyboard is visible.
- Bold and Italic act on the selection or on the next input. The format panel opens above the bar.
- Return in the title moves focus to the body and adds no line break to the title.
- A new note opens directly, without a form or a required title. The default flow creates the empty record before it opens.
- The text view follows an interactive keyboard dismissal. Text scales, and checkboxes and table cells have accessibility actions.

## What your app adds

The hooks below let your app add its own tools and panels without a fork.

## Standalone editor

Keep one `NoteEditorCommands` instance per mounted editor. Pass it as `commands:` to `NoteTextEditor`, along with a stable `inputAccessoryView:` if needed. Use `onResponderChange:` for window attachment and detachment. Keep only a weak reference to the supplied view. Leave its delegate and text storage to the package.

1. Use `perform(_:)` for editing commands. Use `focus()` and `resignFocus()` for the body. Check `responder?.isFirstResponder` when deciding whether to transfer focus.
2. Call `captureSelection()` before presenting a panel. Wait for composition to settle if necessary. A valid bookmark for an empty document has a nil logical selection.
3. Use `setInputView(_:)` to swap in a keyboard panel and pass nil to return to typing. For a sheet, restore after dismissal when the editor can take focus.
4. Call `restoreSelection(_:)` on cancel. After a confirmed change, pass the new logical target and the value of `session.revision` immediately after the edit to `restoreSelection(_:afterEdit:revision:)`. Keep the result available if restoration fails and ask for a new target. Never guess a nearby insertion point.
