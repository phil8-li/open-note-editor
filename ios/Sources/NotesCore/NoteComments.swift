import Foundation
import Observation

public struct NoteCommentAnchor: Hashable, Codable, Sendable {
    public enum Invalidation: String, Codable, Sendable { case blockRemoved, textRemoved }
    public let blockID: String
    public var cell: NoteCellIndex?
    public var from: Int
    public var to: Int
    /// For display only. Never used to search for a new place.
    public let quote: String
    /// Set once, never cleared.
    public var invalidation: Invalidation?

    public init(blockID: String, cell: NoteCellIndex? = nil, from: Int, to: Int, quote: String, invalidation: Invalidation? = nil) {
        self.blockID = blockID
        self.cell = cell
        self.from = from
        self.to = to
        self.quote = quote
        self.invalidation = invalidation
    }

    /// The place after one operation. A removed place stays removed, also when the same words stand elsewhere.
    public func mapped(through operation: NoteOperation, before: NoteFile, after: NoteFile) -> NoteCommentAnchor {
        if invalidation != nil { return self }
        switch operation {
        case .replaceText(let id, let editedCell, let start, let end, _, let text) where sameBytes(id, blockID) && editedCell == cell:
            guard after.block(id: blockID) != nil else { return invalidated(.blockRemoved) }
            return shifted(start, end, inserted: text.utf16.count)
        case .replace(let id, let blocks):
            if sameBytes(id, blockID), cell == nil, let moved = movedToPiece(blocks.count, before: before, after: after) { return moved }
            return mapped(from: before, to: after)
        default: return mapped(from: before, to: after)
        }
    }

    /// Between two versions of the note without the operation: the smallest change of the block's text.
    func mapped(from before: NoteFile, to after: NoteFile) -> NoteCommentAnchor {
        if invalidation != nil { return self }
        guard let block = after.block(id: blockID) else { return invalidated(.blockRemoved) }
        guard let next = Self.text(of: block, cell) else { return invalidated(.textRemoved) }
        guard let old = before.block(id: blockID).flatMap({ Self.text(of: $0, cell) }),
              let change = NoteInlineText.difference(from: old, to: next) else { return self }
        return shifted(change.from, change.to, inserted: change.text.utf16.count)
    }

    static func text(of block: NoteBlock, _ cell: NoteCellIndex?) -> String? {
        guard let cell else { return block.plainText }
        guard case .table(let table) = block.content else { return nil }
        return table[cell].map(NoteInlineText.plain)
    }

    private func invalidated(_ reason: Invalidation) -> NoteCommentAnchor {
        var copy = self
        copy.invalidation = reason
        return copy
    }

    private func shifted(_ start: Int, _ end: Int, inserted: Int) -> NoteCommentAnchor {
        if from < to, start <= from, end >= to, start < end { return invalidated(.textRemoved) }
        let delta = inserted - (end - start)
        var copy = self
        if end <= from { copy.from += delta } else if start < from { copy.from = start + inserted }
        if start >= to, !(from == to && end <= from) { return copy }   // Text right after the range does not join it.
        if end <= to { copy.to += delta } else if start < to { copy.to = start }
        copy.to = max(copy.from, copy.to)
        return copy
    }

    /// After a format cut one block into pieces, the anchor goes with its text. Exact pieces only.
    private func movedToPiece(_ count: Int, before: NoteFile, after: NoteFile) -> NoteCommentAnchor? {
        guard count > 1, let old = before.block(id: blockID)?.plainText,
              let path = NoteTree.path(of: blockID, in: after.blocks) else { return nil }
        let siblings = path.count == 1 ? after.blocks : NoteTree.block(at: Array(path.dropLast()), in: after.blocks).children
        let units = Array(old.utf16)
        var at = 0
        for piece in siblings[path.last!...].prefix(count) {
            guard let id = piece.id, let text = piece.plainText else { return nil }
            let part = Array(text.utf16)
            // A heading that the format added is not a piece of the old text.
            guard at + part.count <= units.count, Array(units[at..<(at + part.count)]) == part else {
                if piece.type == "heading" { continue } else { return nil }
            }
            let end = at + part.count
            if from >= at, from < end || (from == end && end == units.count) {
                return NoteCommentAnchor(blockID: id, from: from - at, to: min(to, end) - at, quote: quote)
            }
            at = end
        }
        return nil
    }
}

public struct NoteComment: Identifiable, Hashable, Sendable {
    public let id: String
    public let authorName: String
    public let isOwn: Bool
    public var text: String
    public let createdAt: Date
    public init(id: String, authorName: String, isOwn: Bool, text: String, createdAt: Date) {
        self.id = id
        self.authorName = authorName
        self.isOwn = isOwn
        self.text = text
        self.createdAt = createdAt
    }
}

public struct NoteCommentThread: Identifiable, Hashable, Sendable {
    public let id: String
    /// Nil = about the whole note.
    public var anchor: NoteCommentAnchor?
    public var comments: [NoteComment]
    public var isResolved: Bool
    public init(id: String, anchor: NoteCommentAnchor?, comments: [NoteComment], isResolved: Bool) {
        self.id = id
        self.anchor = anchor
        self.comments = comments
        self.isResolved = isResolved
    }
}

public enum NoteCommentChange: Hashable, Sendable {
    case create(anchor: NoteCommentAnchor?, text: String)
    case reply(threadID: String, text: String)
    case edit(threadID: String, commentID: String, text: String)
    case delete(threadID: String, commentID: String)
    case setResolved(threadID: String, Bool)
}

public enum NoteCommentAction: String, CaseIterable, Hashable, Sendable {
    case reply, copy, copyLink, edit, resolve, reopen, delete

    /// The one list for long press, More, VoiceOver and the menu key.
    public static func available(for comment: NoteComment, in thread: NoteCommentThread, capabilities: NotesCapabilities) -> [Self] {
        guard capabilities.contains(.read) else { return [] }
        return allCases.filter { action in
            switch action {
            case .reply: capabilities.contains(.comment) && !thread.isResolved
            case .copy: true
            case .copyLink: capabilities.contains(.copyLink)
            case .edit: comment.isOwn && capabilities.contains(.comment)
            case .resolve: !thread.isResolved && capabilities.contains(.resolveComment)
            case .reopen: thread.isResolved && capabilities.contains(.resolveComment)
            case .delete: (comment.isOwn && capabilities.contains(.comment)) || capabilities.contains(.deleteAnyComment)
            }
        }
    }
}

@MainActor @Observable public final class NoteCommentsModel {
    public private(set) var threads: [NoteCommentThread] = []
    /// Kept after a failure.
    public private(set) var draft: NoteCommentChange?
    public private(set) var isSubmitting = false
    public private(set) var isLoading = false
    public private(set) var failure: NoteFailure?
    public private(set) var isRevoked = false
    public private(set) var capabilities: NotesCapabilities = []

    @ObservationIgnored private let session: NoteDocumentSession
    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private var draftOperationID: NoteOperationID?
    @ObservationIgnored private var generation: UInt64 = 0
    @ObservationIgnored private var beforeStep: [UInt64: [String: NoteCommentAnchor]] = [:]
    @ObservationIgnored private var afterStep: [UInt64: [String: NoteCommentAnchor]] = [:]

    public init(session: NoteDocumentSession, host: any NotesHost) {
        self.session = session
        self.host = host
        session.observers[ObjectIdentifier(self)] = .init(owner: self) { [weak self] change, before, after in
            self?.sessionChanged(change, before, after)
        }
    }

    public func load() async {
        guard !session.isClosed else { return }
        generation += 1
        let mine = generation
        isLoading = true
        defer { if mine == generation { isLoading = false } }
        do {
            let granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
            guard mine == generation, !session.isClosed else { return }
            guard granted.contains(.read) else { accessRevoked(); return }
            capabilities = granted
            let result = try await host.commentThreads(for: session.key)
            guard mine == generation, !session.isClosed else { return }
            take(result)
            failure = nil
            isRevoked = false
        } catch {
            guard mine == generation, !session.isClosed else { return }
            failed(.from(error))
        }
    }

    /// A second call while one runs returns false. A retry of the same change uses the same operation id.
    @discardableResult public func submit(_ change: NoteCommentChange) async -> Bool {
        guard !isSubmitting, !session.isClosed, !isRevoked, let version = session.version else { return false }
        if draft != change || draftOperationID == nil { draftOperationID = .make() }
        let id = draftOperationID!
        draft = change
        failure = nil
        isSubmitting = true
        generation += 1
        let mine = generation
        defer { if mine == generation { isSubmitting = false } }
        do {
            let granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
            guard mine == generation, !session.isClosed else { return false }
            guard granted.contains(.read) else { accessRevoked(); return false }
            capabilities = granted
            guard isAllowed(change, granted) else { throw NoteFailure.permissionDenied }
            let context = NoteOperationContext(scope: session.key.scope, documentID: session.key.documentID, baseVersion: version, operationID: id)
            let result = try await host.commit(change, context: context)
            guard mine == generation, !session.isClosed else { return false }
            take(result)
            draft = nil
            draftOperationID = nil
            return true
        } catch {
            guard mine == generation, !session.isClosed else { return false }
            failed(.from(error))
            return false
        }
    }

    public func discardDraft() {
        guard !isSubmitting else { return }
        draft = nil
        draftOperationID = nil
        failure = nil
    }

    private func isAllowed(_ change: NoteCommentChange, _ granted: NotesCapabilities) -> Bool {
        func comment(_ threadID: String, _ commentID: String) -> (NoteComment, NoteCommentThread)? {
            guard let thread = threads.first(where: { sameBytes($0.id, threadID) }),
                  let comment = thread.comments.first(where: { sameBytes($0.id, commentID) }) else { return nil }
            return (comment, thread)
        }
        switch change {
        case .create, .reply: return granted.contains(.comment)
        case .edit(let thread, let id, _):
            return comment(thread, id).map { NoteCommentAction.available(for: $0.0, in: $0.1, capabilities: granted).contains(.edit) } ?? false
        case .delete(let thread, let id):
            return comment(thread, id).map { NoteCommentAction.available(for: $0.0, in: $0.1, capabilities: granted).contains(.delete) } ?? false
        case .setResolved: return granted.contains(.resolveComment)
        }
    }

    private func failed(_ failure: NoteFailure) {
        if failure == .notFound { accessRevoked() }
        self.failure = failure
    }

    /// Clears threads and draft at once. Later answers are dropped.
    public func accessRevoked() {
        generation += 1
        threads = []
        draft = nil
        draftOperationID = nil
        isSubmitting = false
        isLoading = false
        isRevoked = true
        failure = .permissionDenied
        capabilities = []
        beforeStep = [:]
        afterStep = [:]
    }

    /// The host knows the saved note. Local edits since then move its anchors, and an anchor that was lost here stays lost.
    private func take(_ result: [NoteCommentThread]) {
        let known = Dictionary(threads.map { (ByteKey($0.id), $0.anchor) }, uniquingKeysWith: { first, _ in first })
        threads = result.map { thread in
            var thread = thread
            if let local = known[ByteKey(thread.id)], let local {
                if thread.anchor?.invalidation == nil { thread.anchor = local }
            } else if let anchor = thread.anchor, let base = session.base?.file,
                      let block = base.block(id: anchor.blockID),
                      Self.quoteMatches(anchor, block) {
                thread.anchor = anchor.mapped(from: base, to: session.file)
            } else if let anchor = thread.anchor, session.file.block(id: anchor.blockID) == nil {
                thread.anchor = anchor.mapped(from: session.file, to: session.file)
            }
            return thread
        }
    }

    /// False for a comment on text that was typed here and is not saved yet: its offsets are already local ones.
    private static func quoteMatches(_ anchor: NoteCommentAnchor, _ block: NoteBlock) -> Bool {
        guard let text = NoteCommentAnchor.text(of: block, anchor.cell), anchor.to <= text.utf16.count, anchor.from <= anchor.to else { return false }
        return sameBytes(text.utf16Slice(anchor.from, anchor.to), anchor.quote)
    }

    // MARK: anchors

    private var anchors: [String: NoteCommentAnchor] {
        Dictionary(threads.compactMap { thread in thread.anchor.map { (thread.id, $0) } }, uniquingKeysWith: { first, _ in first })
    }

    private func sessionChanged(_ change: NoteDocumentSession.Change, _ before: NoteFile, _ after: NoteFile) {
        guard !threads.isEmpty else { return }
        switch change {
        case .applied(let operations, let step):
            if operations.isEmpty { return }
            if beforeStep[step] == nil { beforeStep[step] = anchors }
            trim(step)
            for index in threads.indices {
                guard let anchor = threads[index].anchor else { continue }
                // One operation knows its exact range. More of them are compared by their result.
                threads[index].anchor = operations.count == 1 ? anchor.mapped(through: operations[0], before: before, after: after)
                    : mapped(anchor, through: operations, before, after)
            }
        case .undone(let step):
            afterStep[step] = anchors
            restore(beforeStep[step], before, after)
        case .redone(let step): restore(afterStep[step], before, after)
        case .replaced:
            beforeStep = [:]
            afterStep = [:]
            for index in threads.indices { threads[index].anchor = threads[index].anchor?.mapped(from: before, to: after) }
        }
    }

    private func mapped(_ anchor: NoteCommentAnchor, through operations: [NoteOperation], _ before: NoteFile, _ after: NoteFile) -> NoteCommentAnchor {
        for operation in operations {
            if case .replace(let id, _) = operation, sameBytes(id, anchor.blockID) { return anchor.mapped(through: operation, before: before, after: after) }
        }
        return anchor.mapped(from: before, to: after)
    }

    /// Undo puts the old places back, but a place that was lost stays lost.
    private func restore(_ saved: [String: NoteCommentAnchor]?, _ before: NoteFile, _ after: NoteFile) {
        for index in threads.indices {
            guard let anchor = threads[index].anchor, anchor.invalidation == nil else { continue }
            if let old = saved?[threads[index].id], old.invalidation == nil { threads[index].anchor = old }
            else { threads[index].anchor = anchor.mapped(from: before, to: after) }
        }
    }

    private func trim(_ step: UInt64) {
        let limit = UInt64(NoteDocumentSession.undoLimit)
        guard step > limit, beforeStep.count > NoteDocumentSession.undoLimit else { return }
        beforeStep = beforeStep.filter { $0.key + limit > step }
        afterStep = afterStep.filter { $0.key + limit > step }
    }
}
