import Foundation

/// Every built-in text of NotesUI. English defaults, each one can be replaced. `%@` and `%d` are filled in.
public struct NotesStrings: Sendable {
    public init() {}

    // Collections
    public var allNotes = "All Notes"
    public var archive = "Archive"
    public var folders = "Folders"
    public var untitled = "Untitled"
    public var search = "Search"
    public var searchPrompt = "Search notes"
    public var newNote = "New note"
    public var select = "Select"
    public var cancel = "Cancel"
    public var done = "Done"
    public var selectedCount = "%d selected"
    public var noteCount = "%d notes"
    public var oneNote = "1 note"
    public var emptyCollection = "No notes here"
    public var emptyArchive = "The archive is empty"
    public var noResults = "No results"
    public var move = "Move"
    public var moveToFolder = "Move to folder"
    public var noFolder = "No folder"
    public var archiveAction = "Archive"
    public var restore = "Restore"
    public var favorite = "Add to favorites"
    public var unfavorite = "Remove from favorites"
    public var favoritesOnly = "Favorites only"
    public var filter = "Filter"
    public var sort = "Sort"
    public var sortHost = "Default order"
    public var sortModified = "Last edited"
    public var sortTitle = "Title"
    public var sortedBy = "Sorted: %@"
    public var share = "Share"
    public var more = "More"
    public var retry = "Try again"
    public var openSidebar = "Open sidebar"
    public var archivedOne = "Note archived"
    public var archivedMany = "%d notes archived"
    public var restoredOne = "Note restored"
    public var restoredMany = "%d notes restored"
    public var movedOne = "Note moved"
    public var movedMany = "%d notes moved"
    public var favorited = "Added to favorites"
    public var unfavorited = "Removed from favorites"
    public var partialFailure = "%d of %d did not work. They stay selected."
    public var failedItem = "This note was not changed"
    public var undone = "Undone"
    public var undoExpired = "The note changed since then. Nothing was undone."
    public var shareAudience = "Who can open it"

    // Detail
    public var titlePlaceholder = "Title"
    public var bodyPlaceholder = "Start writing"
    public var insert = "Insert"
    public var format = "Text format"
    public var autoFormat = "Format note"
    public var comments = "Comments"
    public var undo = "Undo"
    public var redo = "Redo"
    public var dismissKeyboard = "Hide keyboard"
    public var bold = "Bold"
    public var italic = "Italic"
    public var underline = "Underline"
    public var strike = "Strikethrough"
    public var code = "Code"
    public var body = "Body"
    public var heading1 = "Title heading"
    public var heading2 = "Heading"
    public var heading3 = "Subheading"
    public var link = "Link"
    public var linkAddress = "Address"
    public var removeLink = "Remove link"
    public var invalidLink = "This is no valid address"
    public var checklist = "Checklist"
    public var bulleted = "Bulleted list"
    public var numbered = "Numbered list"
    public var quote = "Quote"
    public var indent = "Indent"
    public var outdent = "Outdent"
    public var alignLeft = "Align left"
    public var alignCenter = "Align center"
    public var alignRight = "Align right"
    public var textStyle = "Text"
    public var paragraphStyle = "Paragraph"
    public var layoutStyle = "Layout"
    public var history = "History"
    public var tools = "Tools"
    public var mixed = "Mixed"
    public var on = "On"
    public var table = "Table"
    public var divider = "Divider"
    public var photo = "Photo"
    public var file = "File"
    public var editTable = "Edit table"
    public var tableCell = "Row %d, column %d"
    public var image = "Image"
    public var video = "Video"
    public var audio = "Audio"
    public var protectedBlock = "This edit would change a read-only block."
    public var unknownBlock = "Content of another version. It is kept as it is."
    public var toggleCheck = "Toggle checkbox"
    public var uploading = "Adding attachment"
    public var uploadCancelled = "The attachment was not added"
    public var titleReadOnly = "The title of this note cannot be changed here"

    // State
    public var saving = "Saving"
    public var saved = "Saved"
    public var unsaved = "Not saved yet"
    public var pendingConfirmation = "Not confirmed yet. Your text is kept on this device."
    public var draftFailed = "Not saved, and this device cannot keep a draft. The text is only in this open app."
    public var saveFailed = "Not saved. Your text is kept on this device."
    public var loadFailed = "The note did not open"
    public var loading = "Loading"
    public var readOnlyPermission = "You can read this note"
    public var readOnlyArchived = "Archived notes are read only"
    public var readOnlyNewer = "A newer version made this note. It is read only here."
    public var conflictTitle = "This note was also changed elsewhere"
    public var keepLocal = "Keep my version"
    public var keepServer = "Use the other version"
    public var saveCopy = "Save mine as a copy"
    public var copyFailed = "The copy was not saved. Both versions are still here."

    // Failures
    public var offline = "You are offline"
    public var timedOut = "No answer yet"
    public var permissionDenied = "You do not have access"
    public var notFound = "This note does not exist any more"
    public var unsupported = "This app does not offer that"
    public var cancelled = "Canceled"
    public var stale = "The note changed in the meantime"
    public var serviceFailed = "That did not work"

    // Format review
    public var formatReview = "Review format"
    public var formatWholeNote = "Nothing was selected, so this is for the whole note."
    public var formatSelection = "This is for each paragraph of the selection, also when only a part of it is selected."
    public var formatWaiting = "Finish the current word"
    public var formatAsking = "Waiting for your permission"
    public var formatWorking = "Looking for a clearer structure"
    public var formatStale = NoteFormatEngine.staleMessage
    public var formatInvalid = "The format could not be checked. Try again. Your note has not changed."
    public var formatNothing = "There is nothing to format"
    public var formatDeclined = "Nothing was sent"
    public var formatUnavailable = "The format service does not answer. Your note has not changed."
    public var formatApplied = "Format applied"
    public var formatUndone = "Format undone"
    public var before = "Before"
    public var after = "After"
    public var accept = "Accept"
    public var reject = "Reject"
    public var acceptAll = "Accept all"
    public var rejectAll = "Reject all"
    public var apply = "Apply"

    // Dictation
    public var dictationReview = "Review dictation"
    public var rawTranscript = "What was heard"
    public var editedText = "Text to insert"
    public var insertText = "Insert"
    public var discard = "Discard"

    // Comments
    public var commentsEmpty = "No comments yet"
    public var wholeNote = "About the whole note"
    public var anchorRemoved = "The text of this comment was removed"
    public var addComment = "Add a comment"
    public var commentOnSelection = "Comment on the selection"
    public var reply = "Reply"
    public var copy = "Copy"
    public var copyLink = "Copy link"
    public var edit = "Edit"
    public var resolve = "Resolve"
    public var reopen = "Reopen"
    public var resolved = "Resolved"
    public var delete = "Delete"
    public var deleteCommentTitle = "Delete this comment?"
    public var deleteCommentMessage = "This cannot be undone."
    public var send = "Send"
    public var commentsRevoked = "You do not have access to these comments any more"
    public var commentFailed = "Not sent. Your text is still here."

    public var close = "Close"

    public func text(for failure: NoteFailure) -> String {
        switch failure {
        case .offline: offline
        case .timedOut: timedOut
        case .permissionDenied: permissionDenied
        case .notFound: notFound
        case .unsupported: unsupported
        case .cancelled: cancelled
        case .stale: stale
        case .service(let message): message.isEmpty ? serviceFailed : message
        }
    }

    public func text(for error: NoteFormatError, service: NoteFailure?) -> String {
        switch error {
        case .invalidPlan: service == nil ? formatInvalid : formatUnavailable
        case .stale: formatStale
        case .notPermitted: permissionDenied
        case .composing: formatWaiting
        case .nothingToFormat: formatNothing
        case .protectedBlock: protectedBlock
        }
    }

    func filled(_ template: String, _ values: Int...) -> String { String(format: template, arguments: values.map { $0 as any CVarArg }) }
    public func count(_ template: String, _ value: Int) -> String { filled(template, value) }
    public func cell(_ index: NoteCellIndex) -> String { filled(tableCell, index.row + 1, index.column + 1) }
}
