import Foundation

/// The groups of the bottom bar for each page.
@MainActor public enum NotesCommands {
    private typealias ID = NotesCommandID

    /// Note detail: insert, format, auto-format, comments, undo, redo. The keyboard command is separate and always last.
    public static func detail(session: NoteDocumentSession, isFormatOpen: Bool, isFormatting: Bool, strings: NotesStrings) -> [NotesCommandGroup] {
        let isEditable = session.isEditable
        return [
            NotesCommandGroup(id: "tools", label: strings.tools, commands: [
                NotesCommand(id: ID.insert, label: strings.insert, systemImage: "plus", isEnabled: isEditable),
                NotesCommand(id: ID.format, label: strings.format, systemImage: "textformat", isEnabled: isEditable, selection: isFormatOpen ? .on : .off),
                NotesCommand(id: ID.autoFormat, label: strings.autoFormat, systemImage: "wand.and.stars",
                             isEnabled: isEditable && !isFormatting && session.capabilities.contains(.format)),
                NotesCommand(id: ID.comments, label: strings.comments, systemImage: "text.bubble", isEnabled: session.capabilities.contains(.read))
            ]),
            NotesCommandGroup(id: "history", label: strings.history, commands: [
                NotesCommand(id: ID.undo, label: strings.undo, systemImage: "arrow.uturn.backward", isEnabled: isEditable && session.canUndo),
                NotesCommand(id: ID.redo, label: strings.redo, systemImage: "arrow.uturn.forward", isEnabled: isEditable && session.canRedo)
            ])
        ]
    }

    /// The Aa panel. A selection with different values shows `.mixed`.
    public static func formatPanel(session: NoteDocumentSession, pending: NoteStyles?, strings: NotesStrings) -> [NotesCommandGroup] {
        let states = NoteEditing.states(in: session.file, selection: session.selection, pending: pending)
        let isEnabled = session.isEditable && session.selection != nil
        func command(_ id: String, _ label: String, _ image: String) -> NotesCommand {
            NotesCommand(id: id, label: label, systemImage: image, isEnabled: isEnabled, selection: states[id] ?? .off)
        }
        return [
            NotesCommandGroup(id: "paragraph", label: strings.paragraphStyle, commands: [
                command(ID.body, strings.body, "text.alignleft"), command(ID.heading1, strings.heading1, "1.square"),
                command(ID.heading2, strings.heading2, "2.square"), command(ID.heading3, strings.heading3, "3.square"),
                command(ID.quote, strings.quote, "text.quote")
            ]),
            NotesCommandGroup(id: "text", label: strings.textStyle, commands: [
                command(ID.bold, strings.bold, "bold"), command(ID.italic, strings.italic, "italic"), command(ID.underline, strings.underline, "underline"),
                command(ID.strike, strings.strike, "strikethrough"), command(ID.code, strings.code, "chevron.left.forwardslash.chevron.right"),
                command(ID.link, strings.link, "link")
            ]),
            NotesCommandGroup(id: "layout", label: strings.layoutStyle, commands: [
                command(ID.checklist, strings.checklist, "checklist"), command(ID.bulleted, strings.bulleted, "list.bullet"),
                command(ID.numbered, strings.numbered, "list.number"), command(ID.outdent, strings.outdent, "decrease.indent"),
                command(ID.indent, strings.indent, "increase.indent"), command(ID.alignLeft, strings.alignLeft, "text.alignleft"),
                command(ID.alignCenter, strings.alignCenter, "text.aligncenter"), command(ID.alignRight, strings.alignRight, "text.alignright")
            ])
        ]
    }

    /// A page that manages notes. No command here changes text.
    public static func collection(_ route: NotesRoute, model: NotesLibraryModel, strings: NotesStrings) -> [NotesCommandGroup] {
        let selected = model.batch.selection
        if model.isSelecting {
            func command(_ id: String, _ label: String, _ image: String, _ mutation: NoteItemMutation) -> NotesCommand {
                NotesCommand(id: id, label: label, systemImage: image, isEnabled: model.canPerform(mutation, on: selected))
            }
            let canMove = !model.isWorking && selected.contains { model.item($0)?.capabilities.contains(.move) == true && model.item($0)?.isArchived == false }
            let move = NotesCommand(id: ID.move, label: strings.move, systemImage: "folder", isEnabled: canMove)
            return [NotesCommandGroup(id: "batch", label: strings.select, commands: route == .archive
                ? [command(ID.restore, strings.restore, "tray.and.arrow.up", .restore)]
                : [move, command(ID.archive, strings.archiveAction, "archivebox", .archive)])]
        }
        let canCreate = route != .archive && model.capabilities(of: route).contains(.create) && !model.isCreating
        let search = NotesCommand(id: ID.search, label: strings.search, systemImage: "magnifyingglass")
        let select = NotesCommand(id: ID.select, label: strings.select, systemImage: "checkmark.circle", isEnabled: !model.items(in: route).isEmpty)
        let new = NotesCommand(id: ID.newNote, label: strings.newNote, systemImage: "square.and.pencil", isEnabled: canCreate)
        return [NotesCommandGroup(id: "collection", label: strings.tools, commands: route == .archive ? [search, select] : [new, search, select])]
    }
}
