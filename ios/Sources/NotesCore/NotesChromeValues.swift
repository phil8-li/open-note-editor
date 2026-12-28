import Foundation

// MARK: - Feedback

public struct NotesUndoOperation: Sendable {
    public enum Lifetime: Hashable, Sendable {
        /// Move, archive, restore: valid while the account is the same.
        case scope
        /// Format: valid while this document is open.
        case document
    }
    /// `baseVersion` is the version that the original change produced.
    public let context: NoteOperationContext
    public let lifetime: Lifetime
    public let label: String
    /// Runs at most once. Checks scope, version and capability again, then sends a new NotesFeedback with the result.
    public let perform: @MainActor @Sendable () async -> Void

    public init(context: NoteOperationContext, lifetime: Lifetime, label: String, perform: @escaping @MainActor @Sendable () async -> Void) {
        self.context = context
        self.lifetime = lifetime
        self.label = label
        let gate = OnceGate()
        self.perform = {
            guard gate.enter() else { return }
            await perform()
        }
    }
}

/// Lives on the main actor, like every call of `perform`.
@MainActor private final class OnceGate {
    private var isUsed = false
    nonisolated init() {}
    func enter() -> Bool {
        defer { isUsed = true }
        return !isUsed
    }
}

public struct NotesFeedback: Identifiable, Sendable {
    public enum Kind: Hashable, Sendable { case info, success, error }
    public let id: UUID
    public let kind: Kind
    /// Localized.
    public let message: String
    public let undoOperation: NotesUndoOperation?
    public init(id: UUID, kind: Kind, message: String, undoOperation: NotesUndoOperation?) {
        self.id = id
        self.kind = kind
        self.message = message
        self.undoOperation = undoOperation
    }
}

// MARK: - Commands

public enum NotesCommandSelection: Hashable, Sendable { case off, on, mixed }

public struct NotesCommand: Identifiable, Hashable, Sendable {
    /// A constant of NotesCommandID.
    public let id: String
    public var label: String
    public var systemImage: String
    public var isEnabled: Bool
    public var selection: NotesCommandSelection
    public init(id: String, label: String, systemImage: String, isEnabled: Bool = true, selection: NotesCommandSelection = .off) {
        self.id = id
        self.label = label
        self.systemImage = systemImage
        self.isEnabled = isEnabled
        self.selection = selection
    }
}

public enum NotesCommandID {
    // Note detail, in this order
    public static let insert = "insert", format = "format", autoFormat = "auto-format", comments = "comments"
    public static let undo = "undo", redo = "redo"
    /// Always pinned at the end.
    public static let dismissKeyboard = "dismiss-keyboard"
    // Collections. No text format command here
    public static let newNote = "new-note", search = "search", select = "select"
    public static let move = "move", archive = "archive", restore = "restore"
    // Inside the Aa panel
    public static let bold = "bold", italic = "italic", underline = "underline", strike = "strike", code = "code"
    public static let body = "body", heading1 = "heading-1", heading2 = "heading-2", heading3 = "heading-3"
    public static let link = "link", checklist = "checklist", bulleted = "bulleted", numbered = "numbered"
    public static let quote = "quote"
    public static let indent = "indent", outdent = "outdent"
    public static let alignLeft = "align-left", alignCenter = "align-center", alignRight = "align-right"

    /// The commands that change text. None of them belongs on a page that manages notes.
    public static let textFormat: Set<String> = [
        format, autoFormat, bold, italic, underline, strike, code, body, heading1, heading2, heading3,
        link, checklist, bulleted, numbered, quote, indent, outdent, alignLeft, alignCenter, alignRight
    ]
}

public struct NotesCommandGroup: Identifiable, Hashable, Sendable {
    public let id: String
    public var label: String
    public var commands: [NotesCommand]
    public init(id: String, label: String, commands: [NotesCommand]) {
        self.id = id
        self.label = label
        self.commands = commands
    }
}

public struct NotesConfirmation: Hashable, Sendable {
    public var title: String
    public var message: String?
    public var confirmLabel: String
    public var cancelLabel: String
    public init(title: String, message: String?, confirmLabel: String, cancelLabel: String) {
        self.title = title
        self.message = message
        self.confirmLabel = confirmLabel
        self.cancelLabel = cancelLabel
    }
}

public struct NotesContextAction: Identifiable, Hashable, Sendable {
    public let id: String
    public var label: String
    public var systemImage: String
    public var isDestructive: Bool
    public var isEnabled: Bool
    public var confirmation: NotesConfirmation?
    public init(id: String, label: String, systemImage: String, isDestructive: Bool = false, isEnabled: Bool = true, confirmation: NotesConfirmation? = nil) {
        self.id = id
        self.label = label
        self.systemImage = systemImage
        self.isDestructive = isDestructive
        self.isEnabled = isEnabled
        self.confirmation = confirmation
    }
}

/// Measured by NotesUI, which owns the scrolling text view. Both values in window coordinates.
public struct NotesTitleMetrics: Hashable, Sendable {
    public var documentKey: String
    public var titleLastLineMaxY: CGFloat
    public var viewportTop: CGFloat
    public init(documentKey: String, titleLastLineMaxY: CGFloat, viewportTop: CGFloat) {
        self.documentKey = documentKey
        self.titleLastLineMaxY = titleLastLineMaxY
        self.viewportTop = viewportTop
    }
    /// The large title is above the visible area.
    public var isTitleHidden: Bool { titleLastLineMaxY <= viewportTop }
}
