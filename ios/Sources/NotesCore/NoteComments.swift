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

    /// Between two versions of the note without the operations: the smallest change of the block's text. A host that stores
    /// anchors can use this at each save, so that the next reader does not find an old place with new words.
    public func mapped(from before: NoteFile, to after: NoteFile) -> NoteCommentAnchor {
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
            guard at + part.count <= units.count, Array(units[at..<(at + part.count)]) == part else { return nil }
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

    private var parts: (kind: Int, anchor: NoteCommentAnchor?, texts: [String], flag: Bool) {
        switch self {
        case .create(let anchor, let text): (0, anchor, [text], false)
        case .reply(let thread, let text): (1, nil, [thread, text], false)
        case .edit(let thread, let comment, let text): (2, nil, [thread, comment, text], false)
        case .delete(let thread, let comment): (3, nil, [thread, comment], false)
        case .setResolved(let thread, let value): (4, nil, [thread], value)
        }
    }
    /// By bytes: another payload needs another operation id.
    public static func == (a: Self, b: Self) -> Bool {
        let x = a.parts, y = b.parts
        return x.kind == y.kind && x.flag == y.flag && x.anchor == y.anchor && x.texts.count == y.texts.count && zip(x.texts, y.texts).allSatisfy { sameBytes($0, $1) }
    }
    public func hash(into hasher: inout Hasher) {
        let parts = parts
        hasher.combine(parts.kind)
        hasher.combine(parts.flag)
        for text in parts.texts { hasher.combine(bytesOf: text) }
    }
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

    private enum Event {
        case steps([NoteOperationEngine.Step])
        case difference(NoteFile, NoteFile)
    }
    @ObservationIgnored private let session: NoteDocumentSession
    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private var draftOperationID: NoteOperationID?
    /// Raised when the access ends. Answers of older calls are dropped.
    @ObservationIgnored private var epoch: UInt64 = 0
    @ObservationIgnored private var loadRun: UInt64 = 0
    /// Raised by each list that a change returned. A slower load is older than that.
    @ObservationIgnored private var listVersion: UInt64 = 0
    @ObservationIgnored private var beforeStep: [UInt64: [ByteKey: NoteCommentAnchor]] = [:]
    @ObservationIgnored private var afterStep: [UInt64: [ByteKey: NoteCommentAnchor]] = [:]
    /// The note as it was opened, and each edit since then, until the first list arrives. Without this, a comment whose
    /// text was deleted before that would look alive.
    @ObservationIgnored private var opened: NoteFile?
    @ObservationIgnored private var journal: [Event] = []
    @ObservationIgnored private var hasLoaded = false
    /// The edits while a new comment is on its way.
    @ObservationIgnored private var submitJournal: [Event]?
    /// Saves the note. A place in text that the server does not have would be wrong or refused there.
    @ObservationIgnored var saveNote: (@MainActor () async -> Void)?
    static let journalLimit = 400

    public init(session: NoteDocumentSession, host: any NotesHost) {
        self.session = session
        self.host = host
        if session.version != nil { opened = session.file }
        session.observers[ObjectIdentifier(self)] = .init(owner: self) { [weak self] change, before, after in
            self?.sessionChanged(change, before, after)
        }
    }

    // MARK: host

    public func load() async {
        guard !session.isClosed else { return }
        loadRun += 1
        let mine = loadRun, started = epoch, list = listVersion
        func isCurrent() -> Bool { mine == loadRun && started == epoch && !session.isClosed }
        isLoading = true
        defer { if mine == loadRun { isLoading = false } }
        do {
            let granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
            guard isCurrent() else { return }
            guard granted.contains(.read) else { accessRevoked(); return }
            capabilities = granted
            let result = try await host.commentThreads(for: session.key)
            guard isCurrent() else { return }
            isRevoked = false
            if draft == nil { failure = nil }
            if list == listVersion { take(result) }
        } catch {
            guard isCurrent() else { return }
            switch NoteFailure.from(error) {
            case .permissionDenied, .notFound: accessRevoked()
            case let failure: if draft == nil { self.failure = failure }
            }
        }
    }

    /// A second call while one runs returns false. A retry of the same change uses the same operation id.
    @discardableResult public func submit(_ change: NoteCommentChange) async -> Bool {
        guard !isSubmitting, !session.isClosed, !isRevoked, session.version != nil else { return false }
        if draft != change || draftOperationID == nil { draftOperationID = .make() }
        let id = draftOperationID!
        draft = change
        failure = nil
        isSubmitting = true
        submitJournal = []
        let started = epoch
        func isCurrent() -> Bool { started == epoch && !session.isClosed }
        defer {
            if started == epoch {
                isSubmitting = false
                submitJournal = nil
            }
        }
        do {
            var change = change
            if case .create(let anchor?, let text) = change, let saveNote {
                await saveNote()
                guard isCurrent() else { return false }
                if case .failed(_, let failure) = session.state { throw failure }
                if session.hasUnsavedChanges { throw NoteFailure.stale }
                let place = moved(anchor, submitJournal ?? [])
                if place.invalidation != nil { throw NoteFailure.stale }
                change = .create(anchor: place, text: text)
                draft = change
                submitJournal = []
            }
            let granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
            guard isCurrent() else { return false }
            guard granted.contains(.read) else { accessRevoked(); return false }
            capabilities = granted
            guard isAllowed(change, granted), let version = session.version else { throw NoteFailure.permissionDenied }
            let context = NoteOperationContext(scope: session.key.scope, documentID: session.key.documentID, baseVersion: version, operationID: id)
            let result = try await host.commit(change, context: context)
            guard isCurrent() else { return false }
            listVersion += 1
            var sent: NoteCommentAnchor?
            if case .create(let anchor, _) = change { sent = anchor }
            take(result, sent: sent)
            draft = nil
            draftOperationID = nil
            return true
        } catch {
            guard isCurrent() else { return false }
            let failure = NoteFailure.from(error)
            if failure == .permissionDenied, await isUnreadable() {
                if isCurrent() { accessRevoked() }
                return false
            }
            guard isCurrent() else { return false }
            self.failure = failure
            return false
        }
    }

    /// A refused action does not say if the comments may still be read.
    private func isUnreadable() async -> Bool {
        do { return try await !host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope).contains(.read) }
        catch { return NoteFailure.from(error) == .permissionDenied }
    }

    public func discardDraft() {
        guard !isSubmitting else { return }
        draft = nil
        draftOperationID = nil
        failure = nil
    }

    /// Against the list as it is now. A thread can be resolved or gone since the person began to write.
    private func isAllowed(_ change: NoteCommentChange, _ granted: NotesCapabilities) -> Bool {
        func can(_ action: NoteCommentAction, _ threadID: String, _ commentID: String? = nil) -> Bool {
            guard let thread = threads.first(where: { sameBytes($0.id, threadID) }),
                  let comment = thread.comments.first(where: { commentID == nil || sameBytes($0.id, commentID) }) else { return false }
            return NoteCommentAction.available(for: comment, in: thread, capabilities: granted).contains(action)
        }
        switch change {
        case .create: return granted.contains(.comment)
        case .reply(let thread, _): return can(.reply, thread)
        case .edit(let thread, let id, _): return can(.edit, thread, id)
        case .delete(let thread, let id): return can(.delete, thread, id)
        case .setResolved(let thread, let value): return can(value ? .resolve : .reopen, thread)
        }
    }

    /// Clears threads and draft at once. Later answers are dropped.
    public func accessRevoked() {
        epoch += 1
        threads = []
        draft = nil
        draftOperationID = nil
        isSubmitting = false
        submitJournal = nil
        isLoading = false
        isRevoked = true
        failure = .permissionDenied
        capabilities = []
        beforeStep = [:]
        afterStep = [:]
    }

    // MARK: anchors

    /// The host knows the saved note. Local edits since then move its anchors, and an anchor that was lost here stays lost.
    private func take(_ result: [NoteCommentThread], sent: NoteCommentAnchor? = nil) {
        let known = Dictionary(threads.map { (ByteKey($0.id), $0.anchor) }, uniquingKeysWith: { first, _ in first })
        threads = result.map { thread in
            var thread = thread
            guard let anchor = thread.anchor, anchor.invalidation == nil else { return thread }
            if let local = known[ByteKey(thread.id)], let local { thread.anchor = local }
            else if let sent, anchor == sent { thread.anchor = moved(sent, submitJournal ?? []) }
            else if !hasLoaded, let opened, Self.quoteMatches(anchor, opened) { thread.anchor = moved(anchor, journal) }
            else if let base = session.base?.file, Self.quoteMatches(anchor, base) { thread.anchor = anchor.mapped(from: base, to: session.file) }
            else { thread.anchor = Self.checked(anchor, session.file) }
            return thread
        }
        hasLoaded = true
        journal = []
        opened = nil
    }

    private static func quoteMatches(_ anchor: NoteCommentAnchor, _ file: NoteFile) -> Bool {
        guard let text = file.block(id: anchor.blockID).flatMap({ NoteCommentAnchor.text(of: $0, anchor.cell) }),
              anchor.from >= 0, anchor.from <= anchor.to, anchor.to <= text.utf16.count else { return false }
        return sameBytes(text.utf16Slice(anchor.from, anchor.to), anchor.quote)
    }

    /// The host can know a newer text than the quote. A place that does not exist is lost.
    private static func checked(_ anchor: NoteCommentAnchor, _ file: NoteFile) -> NoteCommentAnchor {
        var anchor = anchor
        guard let block = file.block(id: anchor.blockID) else { anchor.invalidation = .blockRemoved; return anchor }
        let length = NoteCommentAnchor.text(of: block, anchor.cell)?.utf16.count ?? -1
        if anchor.from < 0 || anchor.from > anchor.to || anchor.to > length { anchor.invalidation = .textRemoved }
        return anchor
    }

    private func moved(_ anchor: NoteCommentAnchor, _ events: [Event]) -> NoteCommentAnchor {
        events.reduce(anchor) { anchor, event in
            switch event {
            case .steps(let steps): Self.moved(anchor, steps)
            case .difference(let before, let after): anchor.mapped(from: before, to: after)
            }
        }
    }

    /// Each operation knows its exact range in the text right before it.
    private static func moved(_ anchor: NoteCommentAnchor, _ steps: [NoteOperationEngine.Step]) -> NoteCommentAnchor {
        steps.reduce(anchor) { $0.mapped(through: $1.operation, before: $1.before, after: $1.after) }
    }

    private var anchors: [ByteKey: NoteCommentAnchor] {
        Dictionary(threads.compactMap { thread in thread.anchor.map { (ByteKey(thread.id), $0) } }, uniquingKeysWith: { first, _ in first })
    }

    private func sessionChanged(_ change: NoteDocumentSession.Change, _ before: NoteFile, _ after: NoteFile) {
        let event: Event
        switch change {
        case .applied(let steps, _):
            if steps.isEmpty { return }
            event = .steps(steps)
        case .undone, .redone, .replaced: event = .difference(before, after)
        }
        submitJournal?.append(event)
        guard hasLoaded else {
            if case .replaced = change { opened = after; journal = [] } else { record(event) }
            return
        }
        guard !threads.isEmpty else { return }
        switch change {
        case .applied(let steps, let step):
            if beforeStep[step] == nil { beforeStep[step] = anchors }
            trim(step)
            for index in threads.indices { threads[index].anchor = threads[index].anchor.map { Self.moved($0, steps) } }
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

    private func record(_ event: Event) {
        journal.append(event)
        guard journal.count > Self.journalLimit else { return }
        // Long offline work: the first half becomes one difference.
        func first(_ event: Event) -> NoteFile { switch event { case .steps(let steps): steps[0].before; case .difference(let before, _): before } }
        func last(_ event: Event) -> NoteFile { switch event { case .steps(let steps): steps[steps.count - 1].after; case .difference(_, let after): after } }
        let half = Self.journalLimit / 2
        journal.replaceSubrange(0..<half, with: [.difference(first(journal[0]), last(journal[half - 1]))])
    }

    /// Undo puts the old places back, but a place that was lost stays lost.
    private func restore(_ saved: [ByteKey: NoteCommentAnchor]?, _ before: NoteFile, _ after: NoteFile) {
        for index in threads.indices {
            guard let anchor = threads[index].anchor, anchor.invalidation == nil else { continue }
            if let old = saved?[ByteKey(threads[index].id)], old.invalidation == nil { threads[index].anchor = old }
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
