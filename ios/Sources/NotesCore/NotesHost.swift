import Foundation

public struct NotesCapabilities: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let read = Self(rawValue: 1 << 0), edit = Self(rawValue: 1 << 1), create = Self(rawValue: 1 << 2)
    public static let move = Self(rawValue: 1 << 3), archive = Self(rawValue: 1 << 4), restore = Self(rawValue: 1 << 5)
    public static let share = Self(rawValue: 1 << 6), copyLink = Self(rawValue: 1 << 7), favorite = Self(rawValue: 1 << 8)
    public static let attach = Self(rawValue: 1 << 9), format = Self(rawValue: 1 << 10), dictate = Self(rawValue: 1 << 11)
    public static let comment = Self(rawValue: 1 << 12), resolveComment = Self(rawValue: 1 << 13)
    public static let deleteAnyComment = Self(rawValue: 1 << 14), versions = Self(rawValue: 1 << 15)
}

public enum NotesRoute: Hashable, Codable, Sendable {
    case allNotes, archive
    case folder(id: String)
    case note(id: String, parentFolderID: String?)

    private var parts: (kind: Int, id: String?, parent: String?) {
        switch self {
        case .allNotes: (0, nil, nil)
        case .archive: (1, nil, nil)
        case .folder(let id): (2, id, nil)
        case .note(let id, let parent): (3, id, parent)
        }
    }
    public static func == (a: Self, b: Self) -> Bool {
        let x = a.parts, y = b.parts
        return x.kind == y.kind && sameBytes(x.id, y.id) && sameBytes(x.parent, y.parent)
    }
    public func hash(into hasher: inout Hasher) {
        let parts = parts
        hasher.combine(parts.kind)
        hasher.combine(parts.id.map(ByteKey.init))
        hasher.combine(parts.parent.map(ByteKey.init))
    }
}

/// One per window, owned by the host. `root` is never a note.
public struct NotesNavigationState: Hashable, Codable, Sendable {
    public var root: NotesRoute
    public var path: [NotesRoute]
    public init(root: NotesRoute = .allNotes, path: [NotesRoute] = []) {
        self.root = root
        self.path = path
    }
    public var current: NotesRoute { path.last ?? root }
    /// What a sidebar marks: the current collection, or the one below an open note.
    public var activeCollection: NotesRoute {
        path.last { if case .note = $0 { false } else { true } } ?? root
    }
}

public enum NotesTarget: Hashable, Sendable { case library, collection(NotesRoute), note(id: String) }

public struct NoteIcon: Hashable, Sendable {
    public var systemImage: String
    public var emoji: String?
    public init(systemImage: String = "doc.text", emoji: String? = nil) {
        self.systemImage = systemImage
        self.emoji = emoji
    }
}

public struct NoteItem: Identifiable, Hashable, Sendable {
    public let id: String
    public var folderID: String?
    public var title: String
    public var excerpt: String
    /// The one source for card, search and detail.
    public var icon: NoteIcon
    public var modifiedAt: Date
    public var version: NoteVersion
    public var isArchived: Bool
    public var isFavorite: Bool
    public var capabilities: NotesCapabilities
    public init(id: String, folderID: String?, title: String, excerpt: String, icon: NoteIcon, modifiedAt: Date, version: NoteVersion,
                isArchived: Bool = false, isFavorite: Bool = false, capabilities: NotesCapabilities) {
        self.id = id
        self.folderID = folderID
        self.title = title
        self.excerpt = excerpt
        self.icon = icon
        self.modifiedAt = modifiedAt
        self.version = version
        self.isArchived = isArchived
        self.isFavorite = isFavorite
        self.capabilities = capabilities
    }
}

public struct NoteFolder: Identifiable, Hashable, Sendable {
    public let id: String
    public var name: String
    public var icon: NoteIcon
    public var noteCount: Int
    public var capabilities: NotesCapabilities
    public init(id: String, name: String, icon: NoteIcon, noteCount: Int, capabilities: NotesCapabilities) {
        self.id = id
        self.name = name
        self.icon = icon
        self.noteCount = noteCount
        self.capabilities = capabilities
    }
}

public struct NotesLibrary: Hashable, Sendable {
    public var folders: [NoteFolder]
    /// Host order, archived ones included.
    public var items: [NoteItem]
    /// Of the library itself: create, share.
    public var capabilities: NotesCapabilities
    public init(folders: [NoteFolder], items: [NoteItem], capabilities: NotesCapabilities) {
        self.folders = folders
        self.items = items
        self.capabilities = capabilities
    }
}

public enum NoteItemMutation: Hashable, Sendable {
    case move(toFolderID: String?), archive, restore, favorite(Bool)

    public var capability: NotesCapabilities {
        switch self {
        case .move: .move
        case .archive: .archive
        case .restore: .restore
        case .favorite: .favorite
        }
    }
}

public struct NoteItemResult: Sendable {
    public let context: NoteOperationContext
    public let result: Result<NoteVersion, NoteFailure>
    public init(context: NoteOperationContext, result: Result<NoteVersion, NoteFailure>) {
        self.context = context
        self.result = result
    }
}

public enum NoteSaveResult: Equatable, Sendable { case saved(NoteVersion), conflict(NoteSnapshot) }
public enum NoteOperationOutcome: Equatable, Sendable { case applied(NoteVersion), notApplied, unknown }

public struct NoteShareLink: Hashable, Sendable {
    public let url: URL
    /// Who can open the link. Shown before sharing.
    public let audience: String
    public init(url: URL, audience: String) {
        self.url = url
        self.audience = audience
    }
}

public struct NoteAttachment: Hashable, Sendable {
    public let url: String
    public let name: String
    public let blockType: String
    public init(url: String, name: String, blockType: String) {
        self.url = url
        self.name = name
        self.blockType = blockType
    }
}

public struct NoteAttachmentUpload: Sendable {
    public let context: NoteOperationContext
    public let targetBlockID: String?
    public let fileURL: URL
    public let contentType: String
    public init(context: NoteOperationContext, targetBlockID: String?, fileURL: URL, contentType: String) {
        self.context = context
        self.targetBlockID = targetBlockID
        self.fileURL = fileURL
        self.contentType = contentType
    }
}

/// What the app provides. The host checks every permission once more: hidden or disabled UI is no permission check.
public protocol NotesHost: Sendable {
    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities
    func library(in scope: NoteScope) async throws -> NotesLibrary
    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot
    /// Called when a file or draft opens, including in NotesFlow. The default protects read-only blocks.
    @MainActor func blockProtection(for key: NoteDocumentKey, in file: NoteFile) -> NoteBlockProtection
    /// The same operation id twice is one write and the same answer.
    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult
    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome
    func createNote(in folderID: String?, scope: NoteScope, operationID: NoteOperationID, file: NoteFile) async throws -> NoteItem
    /// One result for each context, in order. A partial failure is a normal return, not a throw.
    func mutate(_ mutation: NoteItemMutation, items: [NoteOperationContext]) async throws -> [NoteItemResult]
    func shareLink(for target: NotesTarget, in scope: NoteScope) async throws -> NoteShareLink
    func uploadAttachment(_ upload: NoteAttachmentUpload) async throws -> NoteAttachment
    /// Asks the person before any text leaves the device. False = stop, nothing was sent.
    func authorizeFormat(_ request: NoteFormatRequest) async throws -> Bool
    func formatPlan(for request: NoteFormatRequest) async throws -> NoteFormatPlan
    func commentThreads(for key: NoteDocumentKey) async throws -> [NoteCommentThread]
    func commit(_ change: NoteCommentChange, context: NoteOperationContext) async throws -> [NoteCommentThread]
}

/// Default block protection and optional services.
public extension NotesHost {
    @MainActor func blockProtection(for key: NoteDocumentKey, in file: NoteFile) -> NoteBlockProtection { .init() }
    func createNote(in folderID: String?, scope: NoteScope, operationID: NoteOperationID, file: NoteFile) async throws -> NoteItem { throw NoteFailure.unsupported }
    func shareLink(for target: NotesTarget, in scope: NoteScope) async throws -> NoteShareLink { throw NoteFailure.unsupported }
    func uploadAttachment(_ upload: NoteAttachmentUpload) async throws -> NoteAttachment { throw NoteFailure.unsupported }
    func authorizeFormat(_ request: NoteFormatRequest) async throws -> Bool { throw NoteFailure.unsupported }
    func formatPlan(for request: NoteFormatRequest) async throws -> NoteFormatPlan { throw NoteFailure.unsupported }
    func commentThreads(for key: NoteDocumentKey) async throws -> [NoteCommentThread] { throw NoteFailure.unsupported }
    func commit(_ change: NoteCommentChange, context: NoteOperationContext) async throws -> [NoteCommentThread] { throw NoteFailure.unsupported }
}

// MARK: - Batches

public struct NoteBatchState: Equatable, Sendable {
    public private(set) var selection: Set<String> = []
    public private(set) var failed: [String: NoteFailure] = [:]
    /// What a retry sends again: the failed items only, with their first operation ids.
    public private(set) var failedContexts: [NoteOperationContext] = []

    public init() {}

    public mutating func toggle(_ id: String) {
        if let selected = selection.first(where: { sameBytes($0, id) }) {
            selection.remove(selected)
            forget(id)
        } else { selection.insert(id) }
    }

    public mutating func clear() { self = NoteBatchState() }

    /// Successes leave the selection, failures stay selected.
    public mutating func finish(_ results: [NoteItemResult]) {
        for result in results {
            let id = result.context.documentID
            forget(id)
            switch result.result {
            case .success: selection.remove(id)
            case .failure(let failure):
                selection.insert(id)
                failed[id] = failure
                failedContexts.append(result.context)
            }
        }
    }

    private mutating func forget(_ id: String) {
        failed[id] = nil
        failedContexts.removeAll { sameBytes($0.documentID, id) }
    }
}
