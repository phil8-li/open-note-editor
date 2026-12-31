import Foundation
import Observation

/// One upload at a time for each file. It stops when its place in the note or the permission is gone.
@MainActor @Observable public final class NoteAttachmentModel {
    public struct Upload: Identifiable, Sendable {
        public let id: NoteOperationID
        public let targetBlockID: String?
        public let name: String
    }
    public private(set) var uploads: [Upload] = []

    @ObservationIgnored private let session: NoteDocumentSession
    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private var tasks: [NoteOperationID: Task<Void, Never>] = [:]
    @ObservationIgnored public var onFailure: @MainActor (NoteFailure) -> Void = { _ in }

    @ObservationIgnored fileprivate var protectedMessage: @MainActor () -> String = { NotesStrings().protectedBlock }

    public init(session: NoteDocumentSession, host: any NotesHost) {
        self.session = session
        self.host = host
        session.observers[ObjectIdentifier(self)] = .init(owner: self) { [weak self] _, _, _ in self?.noteChanged() }
    }

    private func protectedRoot(of target: String?) -> NoteBlock? {
        guard let target, let path = NoteTree.path(of: target, in: session.file.blocks) else { return nil }
        var siblings = session.file.blocks
        for index in path {
            let block = siblings[index]
            if session.blockProtection.protects(block) { return block }
            siblings = block.children
        }
        return nil
    }

    /// `after` runs when the file is not needed any more, also after a failure.
    public func add(fileURL: URL, contentType: String, after: @escaping @MainActor () -> Void = {}) {
        guard session.isEditable, let version = session.version else { onFailure(.permissionDenied); after(); return }
        let id = NoteOperationID.make()
        let target = session.selection?.head.blockID
        guard protectedRoot(of: target) == nil else {
            onFailure(.service(message: protectedMessage()))
            after()
            return
        }
        let upload = NoteAttachmentUpload(
            context: NoteOperationContext(scope: session.key.scope, documentID: session.key.documentID, baseVersion: version, operationID: id),
            targetBlockID: target, fileURL: fileURL, contentType: contentType)
        uploads.append(Upload(id: id, targetBlockID: target, name: fileURL.lastPathComponent))
        let host = host, session = session
        tasks[id] = Task { [weak self] in
            defer { after() }
            do {
                func check() async throws {
                    let granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
                    guard granted.contains([.edit, .attach]) else { throw NoteFailure.permissionDenied }
                }
                try await check()
                guard self?.isActive(id) == true else { return }
                if let self, self.protectedRoot(of: target) != nil {
                    throw NoteFailure.service(message: self.protectedMessage())
                }
                let attachment = try await host.uploadAttachment(upload)
                guard self?.isActive(id) == true else { return }
                // The rights can end while a large file is sent.
                try await check()
                guard let self, self.isActive(id) else { return }
                self.insert(attachment, id)
            } catch {
                guard let self, self.isActive(id) else { return }
                self.finish(id)
                self.onFailure(.from(error))
            }
        }
    }

    private func isActive(_ id: NoteOperationID) -> Bool { !session.isClosed && uploads.contains { $0.id == id } }

    private func insert(_ attachment: NoteAttachment, _ id: NoteOperationID) {
        session.composition.whenSettled { [weak self] in
            guard let self, self.isActive(id), let upload = self.uploads.first(where: { $0.id == id }) else { return }
            self.finish(id)
            let caret = upload.targetBlockID.map { NoteSelection(caret: NoteTextPosition(blockID: $0, utf16Offset: 0)) }
            let block = NoteEditing.attachment(attachment)
            do {
                // Protection may have changed during the upload or while composition settled.
                if let root = self.protectedRoot(of: upload.targetBlockID), let id = root.id {
                    try self.session.apply([.insert(place: .after(id), blocks: [block])])
                } else {
                    try self.session.apply(NoteEditing.insertion(of: [block], in: self.session.file, selection: caret))
                }
            } catch let error as NoteOperationError where error.code == .protectedBlock {
                self.onFailure(.service(message: self.protectedMessage()))
            } catch { self.onFailure(.from(error)) }
        }
    }

    private func finish(_ id: NoteOperationID) {
        uploads.removeAll { $0.id == id }
        tasks[id] = nil
    }

    /// Nothing is inserted after this.
    public func cancel(_ id: NoteOperationID) {
        tasks[id]?.cancel()
        finish(id)
    }
    public func cancelAll() { for upload in uploads { cancel(upload.id) } }

    private func noteChanged() {
        for upload in uploads {
            if let target = upload.targetBlockID, session.file.block(id: target) == nil {
                cancel(upload.id)
                onFailure(.cancelled)
            }
        }
    }

    /// The person lost the right to edit or to attach.
    public func accessRevoked() {
        guard !uploads.isEmpty else { return }
        cancelAll()
        onFailure(.permissionDenied)
    }
}

/// Everything that belongs to one open note: session, format, comments, attachments and automatic saving.
@MainActor @Observable public final class NoteDetailModel: Identifiable {
    public let session: NoteDocumentSession
    public let format: NoteFormatModel
    public let comments: NoteCommentsModel
    public let attachments: NoteAttachmentModel

    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored public var strings: NotesStrings
    @ObservationIgnored public var onFeedback: @MainActor (NotesFeedback) -> Void
    @ObservationIgnored public var onSaved: @MainActor (_ id: String, _ version: NoteVersion, _ file: NoteFile) -> Void = { _, _, _ in }
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var isLoaded = false
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private let delay: Duration

    public init(key: NoteDocumentKey, host: any NotesHost, drafts: any NoteDraftStoring, strings: NotesStrings = NotesStrings(),
                autosaveDelay: Duration = .seconds(1), onFeedback: @escaping @MainActor (NotesFeedback) -> Void = { _ in }) {
        session = NoteDocumentSession(key: key, host: host, drafts: drafts)
        format = NoteFormatModel(session: session, host: host)
        comments = NoteCommentsModel(session: session, host: host)
        attachments = NoteAttachmentModel(session: session, host: host)
        self.host = host
        self.strings = strings
        self.onFeedback = onFeedback
        delay = autosaveDelay
        attachments.protectedMessage = { [weak self] in self?.strings.protectedBlock ?? strings.protectedBlock }
        attachments.onFailure = { [weak self] failure in
            guard let self else { return }
            self.send(.error, failure == .cancelled ? self.strings.uploadCancelled : self.strings.text(for: failure))
        }
        comments.saveNote = { [weak self] in await self?.save() }
        session.observers[ObjectIdentifier(self)] = .init(owner: self) { [weak self] change, _, _ in
            if case .replaced = change { return }
            self?.scheduleSave()
        }
    }

    public func open() async {
        guard !isLoaded else { return }
        isLoaded = true
        await session.load()
        if session.version == nil { isLoaded = false; return }
        // Before the first edit, so that each edit moves the places of the comments.
        Task { await comments.load() }
        if case .dirty = session.state { scheduleSave() }
    }

    public func reload() async {
        isLoaded = true
        if case .failed = session.state { await session.retry() } else { await session.load() }
        afterSave()
    }

    // MARK: saving

    private func scheduleSave() {
        timer?.cancel()
        let delay = delay
        timer = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            // A cancelled timer must not cancel a write that was already sent.
            Task { await self.save() }
        }
    }

    public func save() async {
        // A second call waits for the first one, and then saves what is left.
        while let running { await running.value }
        guard !session.isClosed else { return }
        let task = Task {
            await session.save()
            running = nil
        }
        running = task
        await task.value
        afterSave()
    }

    private func reportSaved() {
        if let saved = session.takeConfirmed() { onSaved(session.key.documentID, saved.version, saved.file) }
    }

    private func afterSave() {
        reportSaved()   // The list needs this version for its next change.
        guard !session.isClosed else { return }
        if !session.capabilities.contains([.edit, .attach]) { attachments.accessRevoked() }
        switch session.state {
        case .dirty: scheduleSave()   // Typed while the save was on its way.
        case .failed(_, .permissionDenied) where !session.capabilities.contains(.read): comments.accessRevoked()
        default: break
        }
    }

    /// Saves, then closes. What could not be saved stays as a draft. False when neither the server nor the device took the
    /// text: the note is still open then, and this model has the only copy.
    @discardableResult public func finish() async -> Bool {
        timer?.cancel()
        attachments.cancelAll()
        format.cancel()
        await session.flushDraft()
        // A save that is on its way can leave newer text behind it.
        attempts: for attempt in 0..<3 {
            while let running { await running.value }
            switch session.state {
            case .dirty: await save()
            case .failed, .pendingConfirmation:
                // The network can be back since the last try. Once is enough.
                if attempt > 0 { break attempts }
                await save()
            default: break attempts
            }
        }
        timer?.cancel()
        reportSaved()
        if session.hasUnsavedChanges, session.draftFailure != nil { return false }
        await session.close()
        return true
    }

    /// Without another save: the account is gone.
    public func closeNow() async {
        timer?.cancel()
        attachments.cancelAll()
        format.cancel()
        await session.close()
    }

    /// An archive or a move from a list gave this open note a new version.
    public func versionChanged(from old: NoteVersion, to new: NoteVersion) { session.adoptVersion(new, replacing: old) }

    // MARK: format

    /// Applies the accepted parts, and offers one undo while this note is open.
    @discardableResult public func confirmFormat() async -> Bool {
        await confirmFormat(onApplied: onFeedback)
    }

    /// Let a presentation defer only the success message. The edit and the undo mark are immediate.
    package func confirmFormat(onApplied: @MainActor (NotesFeedback) -> Void) async -> Bool {
        do { try await format.confirm() } catch {
            // A second tap or a cancel is no failure.
            if let error = error as? NoteFormatError { send(.error, strings.text(for: error, service: format.serviceFailure)) }
            return false
        }
        guard let version = session.version else { return true }
        let mark = session.mark
        let context = NoteOperationContext(scope: session.key.scope, documentID: session.key.documentID, baseVersion: version, operationID: .make())
        let undo = NotesUndoOperation(context: context, lifetime: .document, label: strings.undo) { [weak self] in await self?.undoFormat(mark) }
        onApplied(NotesFeedback(id: UUID(), kind: .success, message: strings.formatApplied, undoOperation: undo))
        return true
    }

    /// Only while the format is the last change of this open note. The own saves of it do not count, any other new version does.
    private func undoFormat(_ mark: NoteDocumentSession.Mark) async {
        guard !session.isClosed else { return }
        if session.composition.isComposing {
            session.composition.whenSettled { [weak self] in Task { await self?.undoFormat(mark) } }
            return
        }
        let granted: NotesCapabilities
        do { granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope) }
        catch {
            if !session.isClosed { send(.error, strings.text(for: .from(error))) }
            return
        }
        guard !session.isClosed else { return }
        // Another word began while the host answered. The rights count at the moment of the undo.
        if session.composition.isComposing { await undoFormat(mark); return }
        guard granted.contains([.edit, .format]) else { send(.error, strings.permissionDenied); return }
        // An input method can have added a word, and that word is not the format.
        session.undo(only: mark) { [weak self] isUndone in
            guard let self, !self.session.isClosed else { return }
            if isUndone { self.send(.info, self.strings.formatUndone) } else { self.send(.error, self.strings.undoExpired) }
        }
    }

    private func send(_ kind: NotesFeedback.Kind, _ message: String) {
        onFeedback(NotesFeedback(id: UUID(), kind: kind, message: message, undoOperation: nil))
    }
}
