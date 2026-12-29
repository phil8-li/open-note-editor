import Foundation
import Observation

public enum NoteReadOnlyReason: Hashable, Sendable { case permission, archived, newerFormat }

public enum NoteDocumentState: Equatable, Sendable {
    case clean, dirty
    case saving(NoteOperationID)
    /// Sent, and the answer was lost. `operationOutcome` is asked before any retry.
    case pendingConfirmation(NoteOperationID)
    /// The draft is kept, and a retry uses the same id.
    case failed(NoteOperationID, NoteFailure)
    case conflict(NoteConflict)
    case readOnly(NoteReadOnlyReason)
}

public enum NoteConflictChoice: Hashable, Sendable { case keepLocal, keepServer, saveLocalAsCopy }

/// One open note. Local changes are immediate, and every answer of the host is checked against the current state before it counts.
@MainActor @Observable public final class NoteDocumentSession {
    public let key: NoteDocumentKey
    public private(set) var file: NoteFile
    /// Nil until loaded.
    public private(set) var version: NoteVersion?
    /// +1 for each local change, undo and redo included.
    public private(set) var revision: UInt64 = 0
    public private(set) var state: NoteDocumentState = .clean
    public private(set) var capabilities: NotesCapabilities = []
    public private(set) var canUndo = false
    public private(set) var canRedo = false
    /// An explicit policy overrides the host for this session. Old snapshots were checked under the old policy.
    public var blockProtection: NoteBlockProtection {
        get { protectionOverride ?? loadedProtection }
        set {
            if newValue != blockProtection { clearHistory() }
            protectionOverride = newValue
        }
    }
    private var protectionOverride: NoteBlockProtection?
    private var loadedProtection = NoteBlockProtection()
    public var selection: NoteSelection?
    @ObservationIgnored public let composition = NoteCompositionGate()
    /// Why the last "save as a copy" did not work. The conflict is still there then.
    public private(set) var copyFailure: NoteFailure?
    public private(set) var isClosed = false
    /// The device could not keep the last draft, or could not read it. The text is only in memory then.
    public private(set) var draftFailure: NoteFailure?

    private struct Step {
        let id: UInt64
        var blocks: [NoteBlock]
        var title: String?
        var selection: NoteSelection?
        var kind: StepKind
    }
    private enum StepKind { case single, typing, title }
    private struct Sent { let context: NoteOperationContext; let file: NoteFile; let revision: UInt64 }

    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private let drafts: any NoteDraftStoring
    @ObservationIgnored private var ledger = NoteOperationLedger()
    @ObservationIgnored private var undoSteps: [Step] = []
    @ObservationIgnored private var redoSteps: [Step] = []
    @ObservationIgnored private var nextStepID: UInt64 = 1
    @ObservationIgnored private var sent: Sent?
    @ObservationIgnored private var copyOperationID: NoteOperationID?
    @ObservationIgnored private var foreignVersions: UInt64 = 0
    @ObservationIgnored private(set) var base: NoteSnapshot?
    /// Raised by load, save, retry, resolve and close. An answer for an older run is dropped.
    @ObservationIgnored private var run: UInt64 = 0
    @ObservationIgnored private var draftTimer: Task<Void, Never>?
    /// The last save that the host confirmed and nobody asked for yet.
    @ObservationIgnored private var confirmed: NoteSnapshot?
    @ObservationIgnored private var draftWrites: Task<Void, Never>?
    @ObservationIgnored var observers: [ObjectIdentifier: Observer] = [:]
    static let undoLimit = 100

    enum Change {
        case applied([NoteOperationEngine.Step], step: UInt64)
        case undone(step: UInt64)
        case redone(step: UInt64)
        case replaced
    }
    struct Observer {
        weak var owner: AnyObject?
        let notify: @MainActor (Change, _ before: NoteFile, _ after: NoteFile) -> Void
    }

    public init(key: NoteDocumentKey, host: any NotesHost, drafts: any NoteDraftStoring, blockProtection: NoteBlockProtection? = nil) {
        protectionOverride = blockProtection
        self.key = key
        self.host = host
        self.drafts = drafts
        file = .new()
    }

    /// False while the note is not loaded, read only, in conflict or closed. The host decides once more at each save.
    public var isEditable: Bool {
        guard !isClosed, version != nil, capabilities.contains(.edit) else { return false }
        switch state {
        case .readOnly, .conflict: return false
        default: return true
        }
    }

    /// False when the person may not see the text now. A session can still hold unsaved text then, until the right is back.
    public var isReadable: Bool { version != nil && capabilities.contains(.read) }

    /// Changes that the host has not confirmed.
    public var hasUnsavedChanges: Bool {
        switch state {
        case .clean, .readOnly: return false
        case .failed: return version != nil
        default: return true
        }
    }

    private func begin() -> UInt64 { run += 1; return run }
    private func isCurrent(_ token: UInt64) -> Bool { !isClosed && token == run }

    // MARK: load

    /// A saved draft wins over the server text. A server text that is not the base of the draft is a conflict.
    /// What is typed while an open note loads again wins over the answer.
    public func load() async {
        guard !isClosed else { return }
        if case .saving = state { return }
        if composition.isComposing {
            composition.whenSettled { [weak self] in Task { await self?.load() } }
            return
        }
        let token = begin()
        let start = revision
        func isUntouched() -> Bool { isCurrent(token) && revision == start && !composition.isComposing }
        var draft: NoteDraft?
        if version != nil, hasUnsavedChanges {
            draft = currentDraft()
            // The answer can take this text off the screen.
            await writeDraft()
        } else {
            do { draft = try await drafts.load(key) } catch { if isCurrent(token) { draftFailure = .from(error) } }
        }
        guard isUntouched() else { return }
        var granted: NotesCapabilities?
        let server: NoteSnapshot
        do {
            let rights = try await host.capabilities(for: .note(id: key.documentID), in: key.scope)
            guard isUntouched() else { return }
            granted = rights
            guard rights.contains(.read) else { throw NoteFailure.permissionDenied }
            server = try await host.loadDocument(key)
        } catch {
            guard isUntouched() else { return }
            loadFailed(.from(error), draft: draft, granted: granted)
            return
        }
        guard isUntouched() else { return }
        capabilities = granted ?? []

        if let reason = readOnlyReason(capabilities, server.file) {
            if keepOnlyCopy(.permissionDenied, granted: capabilities) { return }
            // The draft stays on disk. It is neither shown as saved nor lost.
            adopt(server.file, base: server, state: .readOnly(reason))
            return
        }
        guard let draft else {
            adopt(server.file, base: server, state: .clean)
            return
        }
        if let pending = draft.pendingOperationID, let baseVersion = draft.base?.version {
            // First what happened to the save, also when the text looks the same: a lost request can still arrive.
            let outcome = try? await host.operationOutcome(context(pending, base: baseVersion))
            guard isUntouched() else { return }
            if settle(draft, pending, baseVersion, outcome, server) { return }
        }
        if Self.sameContent(draft.file, server.file) {
            adopt(server.file, base: server, state: .clean)
            enqueueDraft(nil)
        } else if draft.base?.version == server.version {
            adopt(draft.file, base: server, state: .dirty)
            enqueueDraft(currentDraft())
        } else {
            adopt(draft.file, base: draft.base, state: .conflict(NoteConflict(base: draft.base, local: draft.file, server: server)))
            version = server.version
            enqueueDraft(currentDraft())
        }
    }

    /// False when the save was never applied and its base is gone.
    private func settle(_ draft: NoteDraft, _ id: NoteOperationID, _ baseVersion: NoteVersion, _ outcome: NoteOperationOutcome?, _ server: NoteSnapshot) -> Bool {
        var landed: NoteVersion?
        if case .applied(let version)? = outcome { landed = version }
        else if outcome != .notApplied, server.version != baseVersion, let sent = draft.pendingFile, Self.sameContent(sent, server.file) { landed = server.version }

        guard let landed else {
            guard server.version == baseVersion else { return false }
            adopt(draft.file, base: server, state: .pendingConfirmation(id))
            restoreSent(draft)
            return true
        }
        let isOnlyWhatWasSent = draft.pendingFile.map { Self.sameContent($0, draft.file) } ?? false
        if Self.sameContent(draft.file, server.file) || (isOnlyWhatWasSent && server.version != landed) {
            adopt(server.file, base: server, state: .clean)
            enqueueDraft(nil)
        } else if server.version == landed {
            // What was typed after the save is still local. The server has the list of applied operations.
            var file = draft.file
            file.envelope = Self.envelope(server.file, title: draft.file.title)
            adopt(file, base: server, state: .dirty)
            enqueueDraft(currentDraft())
        } else {
            let base = draft.pendingFile.map { NoteSnapshot(file: $0, version: landed) } ?? draft.base
            adopt(draft.file, base: base, state: .conflict(NoteConflict(base: base, local: draft.file, server: server)))
            version = server.version
            enqueueDraft(currentDraft())
        }
        return true
    }

    private func restoreSent(_ draft: NoteDraft) {
        guard let id = draft.pendingOperationID, let base = draft.base, let file = draft.pendingFile else { return }
        // No revision of this session is the one that was sent, unless the text is the same.
        sent = Sent(context: context(id, base: base.version), file: file, revision: Self.sameContent(file, draft.file) ? revision : .max)
    }

    /// True when the device could not take the draft, and this session has the only copy. Without the right to read, it is
    /// kept but not shown: see `isReadable`.
    private func keepOnlyCopy(_ failure: NoteFailure, granted: NotesCapabilities) -> Bool {
        guard version != nil, hasUnsavedChanges, draftFailure != nil else { return false }
        capabilities = granted.subtracting(.edit)
        state = .failed(sent?.context.operationID ?? .make(), failure)
        return true
    }

    private func loadFailed(_ failure: NoteFailure, draft: NoteDraft?, granted: NotesCapabilities?) {
        let isAbsent = failure == .permissionDenied || failure == .notFound
        if version != nil, !isAbsent { return }
        if isAbsent, keepOnlyCopy(failure, granted: failure == .notFound ? granted ?? capabilities : []) { return }
        if let draft, !isAbsent, let base = draft.base {
            // Without an answer the rights are not known. The next save asks for them.
            capabilities = granted ?? [.read, .edit]
            if let reason = readOnlyReason(capabilities, base.file) {
                adopt(base.file, base: base, state: .readOnly(reason))
                return
            }
            adopt(draft.file, base: base, state: draft.pendingOperationID.map { .pendingConfirmation($0) } ?? .dirty)
            restoreSent(draft)
        } else {
            if isAbsent { capabilities = [] }
            let before = file
            file = .new()
            base = nil
            version = nil
            clearHistory()
            revision += 1
            state = .failed(.make(), failure)
            notify(.replaced, before)
        }
    }

    private func readOnlyReason(_ granted: NotesCapabilities, _ file: NoteFile) -> NoteReadOnlyReason? {
        if file.isNewerThanReader { return .newerFormat }
        if granted.contains(.edit) { return nil }
        return granted.contains(.restore) ? .archived : .permission
    }

    private func adopt(_ next: NoteFile, base: NoteSnapshot?, state: NoteDocumentState) {
        let before = file
        if protectionOverride == nil { loadedProtection = host.blockProtection(for: key, in: next) }
        file = next
        self.base = base
        version = base?.version
        sent = nil
        foreignVersions += 1
        clearHistory()
        revision += 1
        self.state = state
        notify(.replaced, before)
    }

    private func clearHistory() {
        undoSteps = []
        redoSteps = []
        updateHistoryFlags()
    }

    static func sameContent(_ a: NoteFile, _ b: NoteFile) -> Bool { a.blocks == b.blocks && sameBytes(a.title, b.title) }

    // MARK: local changes

    private func checkEditable() throws {
        guard !isClosed else { throw NoteFailure.cancelled }
        guard version != nil else { throw NoteFailure.stale }
        if case .conflict = state { throw NoteFailure.stale }
        guard isEditable else { throw NoteFailure.permissionDenied }
    }

    /// Local and synchronous. One call is one undo step, unless `coalesce` joins it to the last typing step.
    public func apply(_ operations: [NoteOperation], coalesce: Bool = false) throws {
        try checkEditable()
        let context = NoteOperationContext(scope: key.scope, documentID: key.documentID, baseVersion: version!, operationID: .make())
        var steps: [NoteOperationEngine.Step] = []
        guard case .applied(var next, _) = try NoteOperationEngine.apply(operations, to: file, context: context, ledger: &ledger, steps: &steps, protection: blockProtection) else { return }
        // The file names the saves of this device, not each typed letter.
        next.envelope = file.envelope
        // History stores whole snapshots. Never retain a way back across a new protected root,
        // including one introduced midway through a coalesced typing step.
        let step = record(coalesce ? .typing : .single)
        if steps.contains(where: \.addsProtection) { clearHistory() }
        commit(next, .applied(steps, step: step))
    }

    /// Inserts the edited text of a dictation as one undo step. The place must still be in this note.
    public func insert(_ draft: NoteDictationDraft) throws {
        guard draft.key == key else { throw NoteFailure.stale }
        guard !composition.isComposing else { throw NoteFormatError.composing }
        let projection = NoteEditorProjection(file: file, protection: blockProtection)
        var from = projection.length, to = projection.length
        if let place = draft.insertion {
            guard place.anchor.cell == nil, let a = projection.offset(of: place.anchor), let b = projection.offset(of: place.head) else { throw NoteFailure.stale }
            from = min(a, b)
            to = max(a, b)
        }
        if let line = projection.protectedLine(from: from, to: to) {
            throw NoteOperationError(code: .protectedBlock, index: 0, blockID: line.blockID)
        }
        try apply(projection.edit(from: from, to: to, text: draft.editedText, in: file).operations)
    }

    /// A title typed in a row is one undo step.
    public func setTitle(_ title: String) throws {
        try checkEditable()
        guard file.canStoreTitle else { throw NoteFailure.unsupported }
        if sameBytes(file.title, title) { return }
        var next = file
        next.title = title
        let step = record(.title)
        commit(next, .applied([], step: step))
    }

    private func record(_ kind: StepKind) -> UInt64 {
        redoSteps = []
        if kind != .single, let last = undoSteps.last, last.kind == kind { return last.id }
        let id = nextStepID
        nextStepID += 1
        undoSteps.append(Step(id: id, blocks: file.blocks, title: file.title, selection: selection, kind: kind))
        if undoSteps.count > Self.undoLimit { undoSteps.removeFirst() }
        return id
    }

    private func commit(_ next: NoteFile, _ change: Change) {
        let before = file
        file = next
        revision += 1
        updateHistoryFlags()
        switch state {
        case .clean, .dirty, .failed: state = .dirty
        default: break   // A sent save keeps its id until its outcome is known.
        }
        notify(change, before)
        scheduleDraft()
    }

    /// Ends the current typing step, for example when the caret moves.
    public func endTypingStep() {
        if undoSteps.last?.kind != .single, !undoSteps.isEmpty { undoSteps[undoSteps.count - 1].kind = .single }
    }

    private func updateHistoryFlags() {
        canUndo = !undoSteps.isEmpty
        canRedo = !redoSteps.isEmpty
    }

    /// A state of the note: the local revision, and how often the version changed other than by a save of this session.
    struct Mark: Equatable, Sendable { let revision: UInt64; let foreignVersions: UInt64 }
    var mark: Mark { Mark(revision: revision, foreignVersions: foreignVersions) }

    /// Takes back the last step, after the input method settled. False when the note is not the marked one any more.
    func undo(only mark: Mark, then: @escaping @MainActor (Bool) -> Void) {
        composition.whenSettled { [weak self] in
            guard let self, self.isEditable, self.canUndo, self.mark == mark else { then(false); return }
            self.travel(back: true)
            then(true)
        }
    }

    public func undo() { composition.whenSettled { [weak self] in self?.travel(back: true) } }
    public func redo() { composition.whenSettled { [weak self] in self?.travel(back: false) } }

    private func travel(back: Bool) {
        guard isEditable, let step = back ? undoSteps.popLast() : redoSteps.popLast() else { return }
        let here = Step(id: step.id, blocks: file.blocks, title: file.title, selection: selection, kind: .single)
        if back { redoSteps.append(here) } else { undoSteps.append(here) }
        var next = file
        next.blocks = step.blocks
        if !sameBytes(next.title, step.title) { next.title = step.title }
        selection = step.selection
        commit(next, back ? .undone(step: step.id) : .redone(step: step.id))
    }

    private func notify(_ change: Change, _ before: NoteFile) {
        for (id, observer) in observers {
            if observer.owner == nil { observers[id] = nil } else { observer.notify(change, before, file) }
        }
    }

    // MARK: save

    private func context(_ id: NoteOperationID, base: NoteVersion) -> NoteOperationContext {
        NoteOperationContext(scope: key.scope, documentID: key.documentID, baseVersion: base, operationID: id)
    }

    /// Checks the capabilities again, then sends the note. Waits for the end of a composition.
    public func save() async {
        guard !isClosed else { return }
        if composition.isComposing {
            composition.whenSettled { [weak self] in Task { await self?.save() } }
            return
        }
        switch state {
        case .dirty: await send(.make())
        case .failed, .pendingConfirmation: await retry()
        case .clean, .saving, .conflict, .readOnly: return
        }
    }

    private func send(_ id: NoteOperationID) async {
        guard version != nil else { return }
        let token = begin()
        state = .saving(id)
        do {
            let granted = try await host.capabilities(for: .note(id: key.documentID), in: key.scope)
            guard isCurrent(token) else { return }
            capabilities = granted
            guard granted.contains(.edit) else { throw NoteFailure.permissionDenied }
        } catch {
            guard isCurrent(token) else { return }
            fail(id, .from(error))   // Nothing was sent.
            return
        }
        let request: Sent
        if let sent, sent.context.operationID == id {
            request = sent           // The same id always has the same payload.
        } else {
            var copy = file
            copy.recordApplied(id)
            request = Sent(context: context(id, base: version!), file: copy, revision: revision)
            sent = request
        }
        await writeDraft()
        guard isCurrent(token) else { return }
        do {
            let result = try await host.save(request.file, context: request.context)
            guard isCurrent(token) else { return }
            switch result {
            case .saved(let version): saved(request, version)
            case .conflict(let server): conflicted(with: server)
            }
        } catch {
            guard isCurrent(token) else { return }
            switch NoteFailure.known(error) {
            case .timedOut?, .cancelled?, nil: state = .pendingConfirmation(id)
            case let failure?: fail(id, failure)
            }
        }
    }

    private func fail(_ id: NoteOperationID, _ failure: NoteFailure) {
        if failure == .permissionDenied { capabilities.remove(.edit) }
        state = .failed(id, failure)
    }

    private func saved(_ request: Sent, _ version: NoteVersion) {
        self.version = version
        base = NoteSnapshot(file: request.file, version: version)
        confirmed = base
        file.envelope = Self.envelope(request.file, title: file.title)
        sent = nil
        if revision == request.revision {
            state = .clean
            enqueueDraft(nil)
        } else {
            state = .dirty
            enqueueDraft(currentDraft())
        }
    }

    private static func envelope(_ file: NoteFile, title: String?) -> NoteFile.Envelope {
        var file = file
        if !sameBytes(file.title, title) { file.title = title }
        return file.envelope
    }

    private func conflicted(with server: NoteSnapshot) {
        sent = nil
        if Self.sameContent(file, server.file) {
            adopt(server.file, base: server, state: .clean)
            enqueueDraft(nil)
            return
        }
        copyOperationID = nil
        copyFailure = nil
        state = .conflict(NoteConflict(base: base, local: file, server: server))
        enqueueDraft(currentDraft())
    }

    /// Asks for the outcome first. Only when the host knows that nothing was written, the same operation id is sent again.
    public func retry() async {
        guard !isClosed else { return }
        let id: NoteOperationID, previous = state
        switch state {
        case .failed(let failed, _):
            if version == nil { await load(); return }
            id = failed
        case .pendingConfirmation(let pending): id = pending
        default: return
        }
        let token = begin()
        state = .saving(id)
        do {
            let outcome = try await host.operationOutcome(sent?.context ?? context(id, base: version!))
            guard isCurrent(token) else { return }
            switch outcome {
            case .applied(let version):
                if let sent {
                    saved(sent, version)
                } else {
                    await confirmedAfterRestart(version, token)
                }
            case .notApplied: await send(id)
            case .unknown: state = .pendingConfirmation(id)
            }
        } catch {
            guard isCurrent(token) else { return }
            if case .failed = previous { state = .failed(id, .from(error)) } else { state = previous }
        }
    }

    /// The save arrived before the app was closed. What was sent is only on the server now.
    private func confirmedAfterRestart(_ version: NoteVersion, _ token: UInt64) async {
        let server = try? await host.loadDocument(key)
        guard isCurrent(token) else { return }
        guard let server else { state = .dirty; self.version = version; return }
        if Self.sameContent(server.file, file) {
            adopt(server.file, base: server, state: .clean)
            enqueueDraft(nil)
        } else if server.version == version {
            base = server
            self.version = version
            file.envelope = Self.envelope(server.file, title: file.title)
            state = .dirty
            enqueueDraft(currentDraft())
        } else {
            conflicted(with: server)
        }
    }

    // MARK: conflict

    public func resolveConflict(_ choice: NoteConflictChoice) async {
        guard !isClosed, case .conflict(let conflict) = state else { return }
        copyFailure = nil
        // Another choice ends the copy. A later conflict has another text and needs another note.
        if choice != .saveLocalAsCopy { copyOperationID = nil }
        switch choice {
        case .keepLocal:
            _ = begin()
            foreignVersions += 1
            base = conflict.server
            version = conflict.server.version
            // The envelope of the server has the newest list of applied operations and the ledger of the web engine.
            file.envelope = Self.envelope(conflict.server.file, title: conflict.local.title)
            if conflict.server.file.isNewerThanReader {
                adopt(conflict.server.file, base: conflict.server, state: .readOnly(.newerFormat))
                return
            }
            state = .dirty
            await save()
        case .keepServer:
            _ = begin()
            takeServer(conflict)
        case .saveLocalAsCopy:
            let token = begin()
            let id = copyOperationID ?? .make()
            copyOperationID = id
            do {
                let granted = try await host.capabilities(for: .library, in: key.scope)
                guard isCurrent(token) else { return }
                guard granted.contains(.create) else { throw NoteFailure.permissionDenied }
                _ = try await host.createNote(in: nil, scope: key.scope, operationID: id, file: conflict.local)
                guard isCurrent(token) else { return }
                copyOperationID = nil
                takeServer(conflict)
            } catch {
                guard isCurrent(token) else { return }
                copyFailure = .from(error)   // Both versions are still here.
            }
        }
    }

    private func takeServer(_ conflict: NoteConflict) {
        adopt(conflict.server.file, base: conflict.server,
              state: readOnlyReason(capabilities, conflict.server.file).map { .readOnly($0) } ?? .clean)
        enqueueDraft(nil)
    }

    // MARK: drafts and end

    private func currentDraft() -> NoteDraft {
        var pending: NoteOperationID?, isUnresolved = false
        switch state {
        case .pendingConfirmation(let id): pending = id; isUnresolved = true
        case .saving(let id), .failed(let id, _): pending = id
        default: break
        }
        // Before the request exists, nothing can arrive.
        let payload = sent.flatMap { $0.context.operationID == pending ? $0.file : nil }
        return NoteDraft(key: key, base: base, file: file, pendingOperationID: payload == nil && !isUnresolved ? nil : pending, updatedAt: Date(), pendingFile: payload)
    }

    private func scheduleDraft() {
        guard draftTimer == nil else { return }
        draftTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let self else { return }
            self.draftTimer = nil
            if self.hasUnsavedChanges { self.enqueueDraft(self.currentDraft()) }
        }
    }

    /// Writes go one after another, so an older draft never replaces a newer one. Nil removes the draft.
    private func enqueueDraft(_ draft: NoteDraft?) {
        let previous = draftWrites, drafts = drafts, key = key
        draftWrites = Task { [weak self] in
            await previous?.value
            do {
                if let draft { try await drafts.save(draft) } else { try await drafts.remove(key) }
                self?.draftFailure = nil
            } catch { self?.draftFailure = .from(error) }
        }
    }

    private func writeDraft() async {
        draftTimer?.cancel()
        draftTimer = nil
        enqueueDraft(currentDraft())
        await draftWrites?.value
    }

    /// Writes unsaved changes to the draft store now, for example when the app goes to the background.
    public func flushDraft() async {
        guard !isClosed, version != nil, hasUnsavedChanges else { return }
        await writeDraft()
    }

    /// Drops later answers and writes the draft.
    public func close() async {
        guard !isClosed else { await draftWrites?.value; return }
        let unsaved = version != nil && hasUnsavedChanges
        let draft = currentDraft()
        isClosed = true
        run += 1
        composition.cancelAll()
        draftTimer?.cancel()
        draftTimer = nil
        observers = [:]
        if unsaved { enqueueDraft(draft) }
        await draftWrites?.value
    }

    /// Once for each confirmed save. A loaded or a conflicting version is none.
    func takeConfirmed() -> NoteSnapshot? {
        defer { confirmed = nil }
        return confirmed
    }

    /// Another part of this device changed the note on the server, for example an archive or a move of an open note.
    func adoptVersion(_ version: NoteVersion, replacing old: NoteVersion) {
        guard !isClosed, self.version == old else { return }
        switch state {
        case .clean, .dirty: break
        default: return   // A sent save names the old version. The host answers it.
        }
        self.version = version
        base?.version = version
        foreignVersions += 1
        confirmed = nil
    }
}
