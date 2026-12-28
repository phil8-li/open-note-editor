import Foundation
import NotesUI

struct LabAccount: Identifiable, Hashable, Sendable {
    let slot: Int
    let id: String
    let workspaceID: String
    let displayName: String

    var scope: NoteScope {
        NoteScope(accountID: id, workspaceID: workspaceID)
    }

    static let all: [LabAccount] = [
        LabAccount(slot: 0, id: "acct-alpha", workspaceID: "ws-main", displayName: "Workspace A"),
        LabAccount(slot: 1, id: "acct-beta", workspaceID: "ws-main", displayName: "Workspace B")
    ]
}

struct LabRoundTripStatus: Equatable, Sendable {
    let accountSlot: Int
    let matchesBaseline: Bool
    let baselineByteCount: Int
    let currentByteCount: Int
}

struct LabHarnessEvent: Identifiable, Equatable, Sendable {
    let id: UUID
    let category: String
    let outcome: String
}

/// Synthetic in-memory `NotesHost` supporting two isolated accounts whose folder and note
/// raw IDs intentionally collide (`"1"`), immutable unknown-block round-trip baselines,
/// idempotent operations, fault injection, and a deterministic on-device demo formatter.
actor LabSyntheticHost: NotesHost {
    private struct ScopeStore {
        var folders: [NoteFolder]
        var items: [NoteItem]
        var documents: [String: NoteSnapshot]
        var comments: [String: [NoteCommentThread]]
    }

    private var stores: [NoteScope: ScopeStore] = [:]
    private var baselineUnknownBlocks: [NoteScope: Data] = [:]
    private var saveOutcomes: [String: NoteSaveResult] = [:]
    private var appliedVersions: [String: NoteVersion] = [:]
    private var mutateOutcomes: [String: NoteItemResult] = [:]
    private var createdItems: [String: NoteItem] = [:]
    private var commentOutcomes: [String: [NoteCommentThread]] = [:]
    private var partialFailedOnce: Set<String> = []
    private var versionSequence: Int = 100
    private var commentSequence: Int = 10
    private var noteSequence: Int = 10
    private var faults: LabFaultConfig
    private var events: [LabHarnessEvent] = []
    private var formatAuthorizationHandler: (@MainActor @Sendable (NoteFormatRequest) async -> Bool)?

    private static let fullCapabilities: NotesCapabilities = [
        .read, .edit, .create, .move, .archive, .restore,
        .share, .copyLink, .favorite, .attach, .format, .dictate,
        .comment, .resolveComment, .deleteAnyComment, .versions
    ]

    init(faults: LabFaultConfig = LabFaultConfig()) {
        self.faults = faults
        let seeded = Self.buildInitialState()
        self.stores = seeded.stores
        self.baselineUnknownBlocks = seeded.baselines
    }

    // MARK: - Harness controls

    func setFormatAuthorizationHandler(
        _ handler: (@MainActor @Sendable (NoteFormatRequest) async -> Bool)?
    ) {
        self.formatAuthorizationHandler = handler
    }

    func updateFaults(_ newFaults: LabFaultConfig) {
        self.faults = newFaults
    }

    func currentFaults() -> LabFaultConfig {
        faults
    }

    func recentEvents() -> [LabHarnessEvent] {
        events
    }

    func resetAll() {
        let seeded = Self.buildInitialState()
        stores = seeded.stores
        baselineUnknownBlocks = seeded.baselines
        saveOutcomes.removeAll()
        appliedVersions.removeAll()
        mutateOutcomes.removeAll()
        createdItems.removeAll()
        commentOutcomes.removeAll()
        partialFailedOnce.removeAll()
        events.removeAll()
        versionSequence = 100
        commentSequence = 10
        noteSequence = 10
        record(category: "reset", outcome: "ok")
    }

    func verifyUnknownBlockRoundTrip(
        in scope: NoteScope,
        documentID: String = "1",
        blockID: String = "custom-1"
    ) -> LabRoundTripStatus {
        let slot = LabAccount.all.first(where: { $0.scope == scope })?.slot ?? -1
        let baseline = baselineUnknownBlocks[scope] ?? Data()
        let current = stores[scope]?.documents[documentID]?.file.block(id: blockID)?.json.serialized() ?? Data()
        let matches = !baseline.isEmpty && baseline == current
        return LabRoundTripStatus(
            accountSlot: slot,
            matchesBaseline: matches,
            baselineByteCount: baseline.count,
            currentByteCount: current.count
        )
    }

    /// Simulates a remote edit from another window on the server without modifying
    /// the unknown custom block, producing a new version for conflict / stale-undo tests.
    func injectRemoteEdit(in scope: NoteScope, documentID: String = "1") -> NoteVersion? {
        guard var store = stores[scope], var snapshot = store.documents[documentID] else {
            return nil
        }
        let remoteID = "remote-\(versionSequence + 1)"
        let remoteBlock = NoteBlock(
            id: remoteID,
            type: "paragraph",
            props: NoteJSONObject(),
            content: .inline([.text("Remote update synced from another window.")]),
            children: []
        )
        let previousFile = snapshot.file
        snapshot.file.blocks.insert(remoteBlock, at: min(1, snapshot.file.blocks.count))
        Self.mapCommentAnchors(in: &store, documentID: documentID, from: previousFile, to: snapshot.file)
        let newVersion = nextVersion()
        snapshot.version = newVersion
        store.documents[documentID] = snapshot
        Self.syncItemMetadata(in: &store, documentID: documentID, snapshot: snapshot)
        stores[scope] = store
        record(category: "remote-edit", outcome: "applied")
        return newVersion
    }

    func folderID(for documentID: String, in scope: NoteScope) -> String? {
        stores[scope]?.items.first(where: { $0.id == documentID })?.folderID
    }

    // MARK: - NotesHost

    private static func capabilitiesForItem(_ item: NoteItem, base: NotesCapabilities, isNewerFormat: Bool) -> NotesCapabilities {
        var caps = base
        if item.isArchived {
            caps.remove([.edit, .format, .dictate, .attach, .comment, .resolveComment, .deleteAnyComment, .archive])
        } else {
            caps.remove(.restore)
        }
        if isNewerFormat {
            caps.remove([.edit, .format, .dictate, .attach])
        }
        return caps
    }

    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities {
        guard let store = stores[scope] else {
            return []
        }
        let base = effectiveCapabilities()
        switch target {
        case .library, .collection(.allNotes), .collection(.archive):
            return base
        case .collection(.folder(let id)):
            guard store.folders.contains(where: { $0.id == id }) else {
                return []
            }
            return base
        case .note(let id), .collection(.note(let id, _)):
            guard let item = store.items.first(where: { $0.id == id }),
                  let snap = store.documents[id] else {
                return []
            }
            return Self.capabilitiesForItem(item, base: base, isNewerFormat: snap.file.isNewerThanReader)
        }
    }

    func library(in scope: NoteScope) async throws -> NotesLibrary {
        guard let store = stores[scope] else {
            return NotesLibrary(folders: [], items: [], capabilities: [])
        }
        let baseCaps = effectiveCapabilities()
        let items = store.items.map { item -> NoteItem in
            var copy = item
            let isNewer = store.documents[copy.id]?.file.isNewerThanReader ?? false
            copy.capabilities = Self.capabilitiesForItem(copy, base: baseCaps, isNewerFormat: isNewer)
            return copy
        }
        let folders = store.folders.map { folder -> NoteFolder in
            var copy = folder
            copy.capabilities = baseCaps
            return copy
        }
        return NotesLibrary(folders: folders, items: items, capabilities: baseCaps)
    }

    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot {
        guard let snapshot = stores[key.scope]?.documents[key.documentID] else {
            throw NoteFailure.notFound
        }
        return snapshot
    }

    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult {
        if faults.isOffline {
            record(category: "save", outcome: "offline")
            throw NoteFailure.offline
        }

        // Check per-document rights before returning any cached outcome (e.g. a cached conflict payload).
        let capsBefore = try await capabilities(for: .note(id: context.documentID), in: context.scope)
        guard capsBefore.contains(.edit) else {
            record(category: "save", outcome: "permission-denied")
            throw NoteFailure.permissionDenied
        }

        let opKey = operationKey(context)
        if let existingOutcome = saveOutcomes[opKey] {
            record(category: "save", outcome: "idempotent-hit")
            return existingOutcome
        }

        if faults.lateCallbackDelayMs > 0 {
            try await Task.sleep(for: .milliseconds(faults.lateCallbackDelayMs))
            let capsAfter = try await capabilities(for: .note(id: context.documentID), in: context.scope)
            guard capsAfter.contains(.edit) else {
                record(category: "save", outcome: "permission-denied")
                throw NoteFailure.permissionDenied
            }
            if let existingOutcome = saveOutcomes[opKey] {
                record(category: "save", outcome: "idempotent-hit")
                return existingOutcome
            }
        }

        let caps = try await capabilities(for: .note(id: context.documentID), in: context.scope)
        guard caps.contains(.edit) else {
            record(category: "save", outcome: "permission-denied")
            throw NoteFailure.permissionDenied
        }

        guard var store = stores[context.scope],
              let current = store.documents[context.documentID] else {
            record(category: "save", outcome: "not-found")
            throw NoteFailure.notFound
        }

        if faults.simulateConflictOnNextSave {
            faults.simulateConflictOnNextSave = false
            _ = injectRemoteEdit(in: context.scope, documentID: context.documentID)
            if let updated = stores[context.scope]?.documents[context.documentID] {
                let result = NoteSaveResult.conflict(updated)
                saveOutcomes[opKey] = result
                record(category: "save", outcome: "injected-conflict")
                return result
            }
        }

        if current.version != context.baseVersion {
            let result = NoteSaveResult.conflict(current)
            saveOutcomes[opKey] = result
            record(category: "save", outcome: "conflict")
            return result
        }

        let newVersion = nextVersion()
        var storedFile = file
        if case .file(var obj) = storedFile.envelope {
            var applied = storedFile.appliedOperations
            if !applied.contains(context.operationID.rawValue) {
                applied.append(context.operationID.rawValue)
                obj["appliedOperations"] = .array(applied.map { .string($0) })
                storedFile.envelope = .file(obj)
            }
        }

        let snapshot = NoteSnapshot(file: storedFile, version: newVersion)
        Self.mapCommentAnchors(in: &store, documentID: context.documentID, from: current.file, to: storedFile)
        store.documents[context.documentID] = snapshot
        Self.syncItemMetadata(in: &store, documentID: context.documentID, snapshot: snapshot)
        stores[context.scope] = store

        appliedVersions[opKey] = newVersion
        let result = NoteSaveResult.saved(newVersion)
        saveOutcomes[opKey] = result

        if faults.saveTimesOutAfterApplying {
            record(category: "save", outcome: "applied-then-timed-out")
            throw NoteFailure.timedOut
        }

        record(category: "save", outcome: "saved")
        return result
    }

    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        let opKey = operationKey(context)
        if let version = appliedVersions[opKey] {
            record(category: "outcome", outcome: "applied")
            return .applied(version)
        }
        record(category: "outcome", outcome: "not-applied")
        return .notApplied
    }

    func createNote(
        in folderID: String?,
        scope: NoteScope,
        operationID: NoteOperationID,
        file: NoteFile
    ) async throws -> NoteItem {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        guard effectiveCapabilities().contains(.create) else {
            throw NoteFailure.permissionDenied
        }
        let opKey = "\(scope.accountID)|\(scope.workspaceID)|create|\(operationID.rawValue)"
        if let cached = createdItems[opKey] {
            return cached
        }
        guard var store = stores[scope] else {
            throw NoteFailure.notFound
        }
        noteSequence += 1
        let id = "note-\(noteSequence)"
        let version = nextVersion()
        let snapshot = NoteSnapshot(file: file, version: version)
        let title = file.title ?? Self.extractTitle(from: file)
        let excerpt = Self.extractExcerpt(from: file)
        let item = NoteItem(
            id: id,
            folderID: folderID,
            title: title,
            excerpt: excerpt,
            icon: NoteIcon(systemImage: "doc.text", emoji: nil),
            modifiedAt: Date(),
            version: version,
            isArchived: false,
            isFavorite: false,
            capabilities: effectiveCapabilities()
        )
        store.documents[id] = snapshot
        store.items.insert(item, at: 0)
        Self.recountFolders(in: &store)
        stores[scope] = store
        createdItems[opKey] = item
        record(category: "create", outcome: "ok")
        return item
    }

    func mutate(
        _ mutation: NoteItemMutation,
        items contexts: [NoteOperationContext]
    ) async throws -> [NoteItemResult] {
        if faults.isOffline {
            record(category: "mutate", outcome: "offline")
            throw NoteFailure.offline
        }
        if faults.lateCallbackDelayMs > 0 {
            try await Task.sleep(for: .milliseconds(faults.lateCallbackDelayMs))
        }

        var results: [NoteItemResult] = []
        results.reserveCapacity(contexts.count)

        for (index, context) in contexts.enumerated() {
            guard var store = stores[context.scope],
                  let itemIndex = store.items.firstIndex(where: { $0.id == context.documentID }) else {
                results.append(NoteItemResult(context: context, result: .failure(.notFound)))
                continue
            }

            let caps = try await capabilities(for: .note(id: context.documentID), in: context.scope)
            let opKey = operationKey(context)
            let required: NotesCapabilities
            switch mutation {
            case .move: required = .move
            case .archive: required = .archive
            case .restore: required = .restore
            case .favorite: required = .favorite
            }

            if let cached = mutateOutcomes[opKey] {
                // On replay of an already-applied archive/restore, require the corresponding base capability
                // not to be revoked globally.
                let allowedReplay = effectiveCapabilities().contains(required)
                if allowedReplay {
                    results.append(cached)
                } else {
                    results.append(NoteItemResult(context: context, result: .failure(.permissionDenied)))
                }
                continue
            }

            guard caps.contains(required) else {
                results.append(NoteItemResult(context: context, result: .failure(.permissionDenied)))
                continue
            }

            if faults.partialBatchMoveFailure,
               case .move = mutation,
               contexts.count > 1,
               index % 2 == 1,
               !partialFailedOnce.contains(opKey) {
                partialFailedOnce.insert(opKey)
                results.append(NoteItemResult(context: context, result: .failure(.service(message: "Temporary move failure. Retry the remaining item."))))
                continue
            }

            var item = store.items[itemIndex]
            guard item.version == context.baseVersion else {
                results.append(NoteItemResult(context: context, result: .failure(.stale)))
                continue
            }

            switch mutation {
            case .move(let folderID):
                if let folderID, !store.folders.contains(where: { $0.id == folderID }) {
                    results.append(NoteItemResult(context: context, result: .failure(.notFound)))
                    continue
                }
                item.folderID = folderID
            case .archive:
                item.isArchived = true
            case .restore:
                item.isArchived = false
            case .favorite(let value):
                item.isFavorite = value
            }

            let newVersion = nextVersion()
            item.version = newVersion
            item.modifiedAt = Date()
            store.items[itemIndex] = item
            if var snap = store.documents[context.documentID] {
                snap.version = newVersion
                store.documents[context.documentID] = snap
            }
            Self.recountFolders(in: &store)
            stores[context.scope] = store

            let outcome = NoteItemResult(context: context, result: .success(newVersion))
            mutateOutcomes[opKey] = outcome
            appliedVersions[opKey] = newVersion
            results.append(outcome)
        }

        record(category: "mutate", outcome: "count-\(results.count)")
        return results
    }

    func shareLink(for target: NotesTarget, in scope: NoteScope) async throws -> NoteShareLink {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        guard let account = LabAccount.all.first(where: { $0.scope == scope }),
              let store = stores[scope] else {
            throw NoteFailure.notFound
        }
        let suffix: String
        switch target {
        case .library: suffix = "library"
        case .collection(.allNotes): suffix = "all"
        case .collection(.archive): suffix = "archive"
        case .collection(.folder(let id)):
            guard store.folders.contains(where: { $0.id == id }) else {
                throw NoteFailure.notFound
            }
            suffix = "folder-\(id)"
        case .collection(.note(let id, _)), .note(let id):
            guard store.items.contains(where: { $0.id == id }) else {
                throw NoteFailure.notFound
            }
            suffix = "note-\(id)"
        }
        let caps = try await capabilities(for: target, in: scope)
        guard caps.contains(.share) || caps.contains(.copyLink) else {
            throw NoteFailure.permissionDenied
        }
        let url = URL(string: "https://example.com/share/ws-\(account.slot)/\(suffix)")!
        return NoteShareLink(url: url, audience: "Workspace members (synthetic demo link)")
    }

    func uploadAttachment(_ upload: NoteAttachmentUpload) async throws -> NoteAttachment {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        let ctx = upload.context
        guard let storeBefore = stores[ctx.scope],
              let itemBefore = storeBefore.items.first(where: { $0.id == ctx.documentID }),
              let snapBefore = storeBefore.documents[ctx.documentID] else {
            throw NoteFailure.notFound
        }
        guard itemBefore.version == ctx.baseVersion else {
            throw NoteFailure.stale
        }
        let capsBefore = try await capabilities(for: .note(id: ctx.documentID), in: ctx.scope)
        guard capsBefore.contains(.attach) && capsBefore.contains(.edit) else {
            throw NoteFailure.permissionDenied
        }
        if let targetBlockID = upload.targetBlockID, snapBefore.file.block(id: targetBlockID) == nil {
            throw NoteFailure.notFound
        }

        try await Task.sleep(for: .milliseconds(120))
        try Task.checkCancellation()

        if faults.isOffline {
            throw NoteFailure.offline
        }
        guard let storeAfter = stores[ctx.scope],
              let itemAfter = storeAfter.items.first(where: { $0.id == ctx.documentID }),
              let snapAfter = storeAfter.documents[ctx.documentID] else {
            throw NoteFailure.notFound
        }
        guard itemAfter.version == ctx.baseVersion else {
            throw NoteFailure.stale
        }
        let capsAfter = try await capabilities(for: .note(id: ctx.documentID), in: ctx.scope)
        guard capsAfter.contains(.attach) && capsAfter.contains(.edit) else {
            throw NoteFailure.permissionDenied
        }
        if let targetBlockID = upload.targetBlockID, snapAfter.file.block(id: targetBlockID) == nil {
            throw NoteFailure.notFound
        }

        let name = upload.fileURL.lastPathComponent.isEmpty ? "attachment.bin" : upload.fileURL.lastPathComponent
        let blockType: String
        if upload.contentType.hasPrefix("image/") {
            blockType = "image"
        } else if upload.contentType.hasPrefix("video/") {
            blockType = "video"
        } else if upload.contentType.hasPrefix("audio/") {
            blockType = "audio"
        } else {
            blockType = "file"
        }
        return NoteAttachment(
            url: "https://example.com/attachments/\(upload.context.operationID.rawValue)",
            name: name,
            blockType: blockType
        )
    }

    func authorizeFormat(_ request: NoteFormatRequest) async throws -> Bool {
        guard let item = stores[request.key.scope]?.items.first(where: { $0.id == request.key.documentID }),
              stores[request.key.scope]?.documents[request.key.documentID] != nil else {
            throw NoteFailure.notFound
        }
        guard item.version == request.baseVersion else {
            throw NoteFailure.stale
        }
        let caps = try await capabilities(for: .note(id: request.key.documentID), in: request.key.scope)
        guard caps.contains(.format) && caps.contains(.edit) else {
            throw NoteFailure.permissionDenied
        }
        if let handler = formatAuthorizationHandler {
            return await handler(request)
        }
        return faults.authorizeFormatDecision
    }

    /// Deterministic local demo formatter. No network call or cloud model is invoked.
    /// Strictly preserves every character and UTF-16 grapheme boundary of each source block.
    func formatPlan(for request: NoteFormatRequest) async throws -> NoteFormatPlan {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        guard let itemBefore = stores[request.key.scope]?.items.first(where: { $0.id == request.key.documentID }),
              stores[request.key.scope]?.documents[request.key.documentID] != nil else {
            throw NoteFailure.notFound
        }
        guard itemBefore.version == request.baseVersion else {
            throw NoteFailure.stale
        }
        let capsBefore = try await capabilities(for: .note(id: request.key.documentID), in: request.key.scope)
        guard capsBefore.contains(.format) && capsBefore.contains(.edit) else {
            throw NoteFailure.permissionDenied
        }
        if faults.formatDelayMs > 0 {
            try await Task.sleep(for: .milliseconds(faults.formatDelayMs))
        }
        try Task.checkCancellation()
        if faults.isOffline {
            throw NoteFailure.offline
        }
        guard let itemAfter = stores[request.key.scope]?.items.first(where: { $0.id == request.key.documentID }),
              stores[request.key.scope]?.documents[request.key.documentID] != nil else {
            throw NoteFailure.notFound
        }
        guard itemAfter.version == request.baseVersion else {
            throw NoteFailure.stale
        }
        let capsAfter = try await capabilities(for: .note(id: request.key.documentID), in: request.key.scope)
        guard capsAfter.contains(.format) && capsAfter.contains(.edit) else {
            throw NoteFailure.permissionDenied
        }

        var hasSection = false
        var addedDemoHeading = false
        var planBlocks: [NoteFormatPlan.Block] = []
        planBlocks.reserveCapacity(request.sources.count)

        for source in request.sources {
            if source.kind.hasSuffix("ListItem") {
                planBlocks.append(
                    NoteFormatPlan.Block(
                        id: source.id,
                        segments: [
                            NoteFormatSegment(
                                text: source.text,
                                kind: source.kind,
                                level: nil,
                                headingBefore: nil
                            )
                        ]
                    )
                )
                continue
            }

            if source.kind == "heading" {
                let targetLevel: Int
                if source.level == 3 && hasSection {
                    targetLevel = 3
                } else {
                    targetLevel = 2
                    hasSection = true
                }
                planBlocks.append(
                    NoteFormatPlan.Block(
                        id: source.id,
                        segments: [
                            NoteFormatSegment(
                                text: source.text,
                                kind: "heading",
                                level: targetLevel,
                                headingBefore: nil
                            )
                        ]
                    )
                )
                continue
            }

            let pieces = Self.splitSentencesPreservingExactText(source.text)
            if source.kind == "paragraph" && pieces.count >= 2 && !source.text.contains("\u{FFFC}") {
                let heading: String? = addedDemoHeading ? nil : "Structured Notes"
                if heading != nil {
                    addedDemoHeading = true
                    hasSection = true
                }
                let segments = pieces.enumerated().map { index, piece in
                    NoteFormatSegment(
                        text: piece,
                        kind: index == 0 ? "paragraph" : "bulletListItem",
                        level: nil,
                        headingBefore: index == 0 ? heading : nil
                    )
                }
                planBlocks.append(NoteFormatPlan.Block(id: source.id, segments: segments))
            } else {
                planBlocks.append(
                    NoteFormatPlan.Block(
                        id: source.id,
                        segments: [
                            NoteFormatSegment(
                                text: source.text,
                                kind: "paragraph",
                                level: nil,
                                headingBefore: nil
                            )
                        ]
                    )
                )
            }
        }

        record(category: "format", outcome: "demo-local-plan")
        return NoteFormatPlan(blocks: planBlocks)
    }

    func commentThreads(for key: NoteDocumentKey) async throws -> [NoteCommentThread] {
        guard let store = stores[key.scope],
              store.items.contains(where: { $0.id == key.documentID }) else {
            throw NoteFailure.notFound
        }
        let caps = try await capabilities(for: .note(id: key.documentID), in: key.scope)
        guard caps.contains(.read) else {
            throw NoteFailure.permissionDenied
        }
        return store.comments[key.documentID] ?? []
    }

    func commit(
        _ change: NoteCommentChange,
        context: NoteOperationContext
    ) async throws -> [NoteCommentThread] {
        if faults.isOffline {
            throw NoteFailure.offline
        }
        // Order: live note exists -> per-document rights -> idempotency cache -> baseVersion.
        // Replays after revocation fail with .permissionDenied (no cached text leak);
        // replays of an already-applied comment after an unrelated note edit still return the original result.
        guard var store = stores[context.scope],
              let item = store.items.first(where: { $0.id == context.documentID }),
              store.documents[context.documentID] != nil else {
            throw NoteFailure.notFound
        }
        let caps = try await capabilities(for: .note(id: context.documentID), in: context.scope)
        switch change {
        case .create, .reply, .edit:
            guard caps.contains(.comment) else { throw NoteFailure.permissionDenied }
        case .setResolved:
            guard caps.contains(.resolveComment) else { throw NoteFailure.permissionDenied }
        case .delete:
            guard caps.contains(.comment) || caps.contains(.deleteAnyComment) else {
                throw NoteFailure.permissionDenied
            }
        }

        let opKey = operationKey(context)
        if let cached = commentOutcomes[opKey] {
            return cached
        }
        guard item.version == context.baseVersion else {
            throw NoteFailure.stale
        }
        if case .create(let anchor?, _) = change {
            guard anchor.invalidation == nil,
                  let snap = store.documents[context.documentID],
                  let block = snap.file.block(id: anchor.blockID) else {
                throw NoteFailure.stale
            }
            if anchor.cell == nil, let text = block.plainText {
                guard anchor.from >= 0, anchor.from <= anchor.to, anchor.to <= text.utf16.count else {
                    throw NoteFailure.stale
                }
            }
        }
        var threads = store.comments[context.documentID] ?? []

        switch change {
        case .create(let anchor, let text):
            guard caps.contains(.comment) else { throw NoteFailure.permissionDenied }
            commentSequence += 1
            let comment = NoteComment(
                id: "c-\(commentSequence)",
                authorName: "You",
                isOwn: true,
                text: text,
                createdAt: Date()
            )
            let thread = NoteCommentThread(
                id: "t-\(commentSequence)",
                anchor: anchor,
                comments: [comment],
                isResolved: false
            )
            threads.append(thread)

        case .reply(let threadID, let text):
            guard caps.contains(.comment) else { throw NoteFailure.permissionDenied }
            guard let idx = threads.firstIndex(where: { $0.id == threadID }) else {
                throw NoteFailure.notFound
            }
            commentSequence += 1
            threads[idx].comments.append(
                NoteComment(
                    id: "c-\(commentSequence)",
                    authorName: "You",
                    isOwn: true,
                    text: text,
                    createdAt: Date()
                )
            )

        case .edit(let threadID, let commentID, let text):
            guard caps.contains(.comment) else { throw NoteFailure.permissionDenied }
            guard let tIdx = threads.firstIndex(where: { $0.id == threadID }),
                  let cIdx = threads[tIdx].comments.firstIndex(where: { $0.id == commentID }) else {
                throw NoteFailure.notFound
            }
            guard threads[tIdx].comments[cIdx].isOwn else {
                throw NoteFailure.permissionDenied
            }
            threads[tIdx].comments[cIdx].text = text

        case .delete(let threadID, let commentID):
            guard let tIdx = threads.firstIndex(where: { $0.id == threadID }),
                  let cIdx = threads[tIdx].comments.firstIndex(where: { $0.id == commentID }) else {
                throw NoteFailure.notFound
            }
            let target = threads[tIdx].comments[cIdx]
            let allowed = (target.isOwn && caps.contains(.comment)) || caps.contains(.deleteAnyComment)
            guard allowed else { throw NoteFailure.permissionDenied }
            threads[tIdx].comments.remove(at: cIdx)
            if threads[tIdx].comments.isEmpty {
                threads.remove(at: tIdx)
            }

        case .setResolved(let threadID, let resolved):
            guard caps.contains(.resolveComment) else { throw NoteFailure.permissionDenied }
            guard let tIdx = threads.firstIndex(where: { $0.id == threadID }) else {
                throw NoteFailure.notFound
            }
            threads[tIdx].isResolved = resolved
        }

        store.comments[context.documentID] = threads
        stores[context.scope] = store
        commentOutcomes[opKey] = threads
        record(category: "comment", outcome: "ok")
        return threads
    }

    // MARK: - Helpers

    private func effectiveCapabilities() -> NotesCapabilities {
        var caps = Self.fullCapabilities
        if faults.revokeEditPermission { caps.remove([.edit, .attach, .format]) }
        if faults.revokeFormatPermission { caps.remove(.format) }
        if faults.revokeCommentPermission { caps.remove([.comment, .resolveComment, .deleteAnyComment]) }
        if faults.revokeArchivePermission { caps.remove([.archive, .restore]) }
        return caps
    }

    private func nextVersion() -> NoteVersion {
        versionSequence += 1
        return NoteVersion(rawValue: "v\(versionSequence)")
    }

    private func operationKey(_ context: NoteOperationContext) -> String {
        "\(context.scope.accountID.utf8.count):\(context.scope.accountID)|\(context.scope.workspaceID.utf8.count):\(context.scope.workspaceID)|\(context.documentID.utf8.count):\(context.documentID)|\(context.operationID.rawValue)"
    }

    private func record(category: String, outcome: String) {
        events.insert(LabHarnessEvent(id: UUID(), category: category, outcome: outcome), at: 0)
        if events.count > 25 {
            events.removeLast(events.count - 25)
        }
    }

    private static func splitSentencesPreservingExactText(_ text: String) -> [String] {
        var result: [String] = []
        var start = text.startIndex
        var cursor = text.startIndex
        while cursor < text.endIndex {
            let next = text.index(after: cursor)
            if text[cursor] == "." && next < text.endIndex && text[next] == " " {
                let splitEnd = text.index(after: next)
                if splitEnd < text.endIndex {
                    result.append(String(text[start..<splitEnd]))
                    start = splitEnd
                    cursor = splitEnd
                    continue
                }
            }
            cursor = next
        }
        if start < text.endIndex {
            result.append(String(text[start..<text.endIndex]))
        }
        return result.isEmpty ? [text] : result
    }

    private static func extractTitle(from file: NoteFile) -> String {
        for block in file.blocks {
            if let text = block.plainText?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                return text
            }
        }
        return "Untitled Note"
    }

    private static func extractExcerpt(from file: NoteFile) -> String {
        var sawTitle = false
        var parts: [String] = []
        for block in file.blocks {
            guard let text = block.plainText?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
                continue
            }
            if !sawTitle {
                sawTitle = true
                continue
            }
            parts.append(text)
            if parts.count >= 2 { break }
        }
        return parts.joined(separator: " ")
    }

    private static func mapCommentAnchors(
        in store: inout ScopeStore,
        documentID: String,
        from oldFile: NoteFile,
        to newFile: NoteFile
    ) {
        guard var threads = store.comments[documentID] else { return }
        for idx in threads.indices {
            threads[idx].anchor = threads[idx].anchor?.mapped(from: oldFile, to: newFile)
        }
        store.comments[documentID] = threads
    }

    private static func syncItemMetadata(in store: inout ScopeStore, documentID: String, snapshot: NoteSnapshot) {
        guard let idx = store.items.firstIndex(where: { $0.id == documentID }) else { return }
        // Per contract: copy any non-nil file.title (including "") to NoteItem.title.
        // For .blockArray notes (or non-string title), file.title is nil and the item title stays read-only.
        if let explicitTitle = snapshot.file.title {
            store.items[idx].title = explicitTitle
        }
        store.items[idx].excerpt = extractExcerpt(from: snapshot.file)
        store.items[idx].version = snapshot.version
        store.items[idx].modifiedAt = Date()
    }

    private static func recountFolders(in store: inout ScopeStore) {
        for idx in store.folders.indices {
            let fid = store.folders[idx].id
            store.folders[idx].noteCount = store.items.filter { !$0.isArchived && $0.folderID == fid }.count
        }
    }

    private static func decodeFixture(_ json: String) -> NoteFile {
        do {
            return try NoteDocumentCodec.decode(Data(json.utf8))
        } catch {
            preconditionFailure("Embedded synthetic note fixture failed to decode.")
        }
    }

    private static func buildInitialState() -> (stores: [NoteScope: ScopeStore], baselines: [NoteScope: Data]) {
        let now = Date(timeIntervalSince1970: 1_760_000_000)
        let alphaScope = LabAccount.all[0].scope
        let betaScope = LabAccount.all[1].scope

        // Account A note "1": Chinese + Emoji + link + image attachment + unknown custom block (with 1.0 literal).
        let alphaNote1JSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Alpha Field Log","blocks":[{"id":"h1","type":"heading","props":{"level":1,"textAlignment":"left"},"content":[{"type":"text","text":"Alpha Field Log","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{"textAlignment":"left"},"content":[{"type":"text","text":"记录今日进度 🚀 — check the ","styles":{}},{"type":"text","text":"summary","styles":{"bold":true}},{"type":"text","text":" and ","styles":{}},{"type":"link","href":"https://example.com/field-guide","content":[{"type":"text","text":"field guide","styles":{"italic":true}}]}],"children":[]},{"id":"p2","type":"paragraph","props":{"textAlignment":"left"},"content":[{"type":"text","text":"First sentence ready for edits. Second sentence splits into a bullet. Third sentence tests recovery.","styles":{}}],"children":[]},{"id":"att-1","type":"image","props":{"url":"https://example.com/attachments/sketch-01.png","name":"sketch-01.png","caption":"Site diagram","textAlignment":"left"},"children":[]},{"id":"custom-1","type":"labCustomCallout","props":{"tone":"amber","ratio":1.0,"tags":["alpha","keep"],"ref":"https://example.com/custom"},"content":[{"type":"text","text":"Preserved custom block payload","styles":{}}],"children":[],"extraMeta":{"pinned":true,"weight":2.0}}],"appliedOperations":[]}
        """#

        let alphaNote2JSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Reading Checklist","blocks":[{"id":"h1","type":"heading","props":{"level":1},"content":[{"type":"text","text":"Reading Checklist","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{},"content":[{"type":"text","text":"Verify rapid double-move and partial batch retry.","styles":{}}],"children":[]}],"appliedOperations":[]}
        """#

        let alphaNote3JSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Release Milestones","blocks":[{"id":"h1","type":"heading","props":{"level":1},"content":[{"type":"text","text":"Release Milestones","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{},"content":[{"type":"text","text":"Prepare synthetic integration screenshots across compact and wide sizes.","styles":{}}],"children":[]}],"appliedOperations":[]}
        """#

        // Bare block-array note (no .file envelope): title stays read-only from NoteItem.title.
        let alphaBlockArrayJSON = #"""
        [{"id":"p1","type":"paragraph","props":{"textAlignment":"left"},"content":[{"type":"text","text":"Stored as a bare block array. Body is editable; title stays read-only.","styles":{}}],"children":[]}]
        """#

        let alphaArchivedJSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Archived Prototype","blocks":[{"id":"h1","type":"heading","props":{"level":1},"content":[{"type":"text","text":"Archived Prototype","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{},"content":[{"type":"text","text":"Read-only while archived until restored.","styles":{}}],"children":[]}],"appliedOperations":[]}
        """#

        // Account B note "1": intentionally collides on raw folder ID "1" and note ID "1".
        let betaNote1JSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Beta Launch Brief","blocks":[{"id":"h1","type":"heading","props":{"level":1,"textAlignment":"left"},"content":[{"type":"text","text":"Beta Launch Brief","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{"textAlignment":"left"},"content":[{"type":"text","text":"第二空间记录 ✨ — open ","styles":{}},{"type":"link","href":"https://example.com/beta-plan","content":[{"type":"text","text":"beta checklist","styles":{}}]}],"children":[]},{"id":"att-1","type":"image","props":{"url":"https://example.com/attachments/beta-wire.png","name":"beta-wire.png","caption":"Layout wireframe","textAlignment":"left"},"children":[]},{"id":"custom-1","type":"labCustomMetric","props":{"unit":"ms","threshold":50.0},"content":[],"children":[]}],"appliedOperations":[]}
        """#

        let betaNote2JSON = #"""
        {"format":"open-note-editor/note","schemaVersion":1,"title":"Vendor Matrix","blocks":[{"id":"h1","type":"heading","props":{"level":1},"content":[{"type":"text","text":"Vendor Matrix","styles":{}}],"children":[]},{"id":"p1","type":"paragraph","props":{},"content":[{"type":"text","text":"Compare hardware keyboard behavior and offline storage limits.","styles":{}}],"children":[]}],"appliedOperations":[]}
        """#

        let aFile1 = decodeFixture(alphaNote1JSON)
        let aFile2 = decodeFixture(alphaNote2JSON)
        let aFile3 = decodeFixture(alphaNote3JSON)
        let aFile4 = decodeFixture(alphaBlockArrayJSON)
        let aFileArch = decodeFixture(alphaArchivedJSON)
        let bFile1 = decodeFixture(betaNote1JSON)
        let bFile2 = decodeFixture(betaNote2JSON)

        let aCommentThread = NoteCommentThread(
            id: "t-1",
            anchor: NoteCommentAnchor(
                blockID: "p2",
                cell: nil,
                from: 0,
                to: 14,
                quote: "First sentence",
                invalidation: nil
            ),
            comments: [
                NoteComment(
                    id: "c-1",
                    authorName: "Sam Rivera",
                    isOwn: false,
                    text: "Please confirm the offline retry path before shipping.",
                    createdAt: now.addingTimeInterval(-3600)
                ),
                NoteComment(
                    id: "c-2",
                    authorName: "You",
                    isOwn: true,
                    text: "Verified with timeout-after-apply fault mode.",
                    createdAt: now.addingTimeInterval(-1800)
                )
            ],
            isResolved: false
        )

        var alphaStore = ScopeStore(
            folders: [
                NoteFolder(id: "1", name: "Field Notes", icon: NoteIcon(systemImage: "folder", emoji: nil), noteCount: 2, capabilities: fullCapabilities),
                NoteFolder(id: "2", name: "Planning", icon: NoteIcon(systemImage: "folder", emoji: nil), noteCount: 1, capabilities: fullCapabilities)
            ],
            items: [
                NoteItem(id: "1", folderID: "1", title: aFile1.title ?? extractTitle(from: aFile1), excerpt: extractExcerpt(from: aFile1), icon: NoteIcon(systemImage: "doc.text", emoji: "📝"), modifiedAt: now, version: NoteVersion(rawValue: "a1-v1"), isArchived: false, isFavorite: true, capabilities: fullCapabilities),
                NoteItem(id: "2", folderID: "1", title: aFile2.title ?? extractTitle(from: aFile2), excerpt: extractExcerpt(from: aFile2), icon: NoteIcon(systemImage: "doc.text", emoji: nil), modifiedAt: now.addingTimeInterval(-600), version: NoteVersion(rawValue: "a2-v1"), isArchived: false, isFavorite: false, capabilities: fullCapabilities),
                NoteItem(id: "3", folderID: "2", title: aFile3.title ?? extractTitle(from: aFile3), excerpt: extractExcerpt(from: aFile3), icon: NoteIcon(systemImage: "doc.text", emoji: nil), modifiedAt: now.addingTimeInterval(-1200), version: NoteVersion(rawValue: "a3-v1"), isArchived: false, isFavorite: false, capabilities: fullCapabilities),
                NoteItem(id: "4", folderID: "2", title: "Legacy Block Array", excerpt: "Stored as a bare block array. Body is editable; title stays read-only.", icon: NoteIcon(systemImage: "doc.plaintext", emoji: nil), modifiedAt: now.addingTimeInterval(-1800), version: NoteVersion(rawValue: "a4-v1"), isArchived: false, isFavorite: false, capabilities: fullCapabilities),
                NoteItem(id: "archived-1", folderID: nil, title: aFileArch.title ?? extractTitle(from: aFileArch), excerpt: extractExcerpt(from: aFileArch), icon: NoteIcon(systemImage: "doc.text", emoji: nil), modifiedAt: now.addingTimeInterval(-7200), version: NoteVersion(rawValue: "aa1-v1"), isArchived: true, isFavorite: false, capabilities: fullCapabilities)
            ],
            documents: [
                "1": NoteSnapshot(file: aFile1, version: NoteVersion(rawValue: "a1-v1")),
                "2": NoteSnapshot(file: aFile2, version: NoteVersion(rawValue: "a2-v1")),
                "3": NoteSnapshot(file: aFile3, version: NoteVersion(rawValue: "a3-v1")),
                "4": NoteSnapshot(file: aFile4, version: NoteVersion(rawValue: "a4-v1")),
                "archived-1": NoteSnapshot(file: aFileArch, version: NoteVersion(rawValue: "aa1-v1"))
            ],
            comments: [
                "1": [aCommentThread]
            ]
        )
        recountFolders(in: &alphaStore)

        var betaStore = ScopeStore(
            folders: [
                NoteFolder(id: "1", name: "Studio Plans", icon: NoteIcon(systemImage: "folder", emoji: nil), noteCount: 1, capabilities: fullCapabilities),
                NoteFolder(id: "3", name: "Drafts", icon: NoteIcon(systemImage: "folder", emoji: nil), noteCount: 1, capabilities: fullCapabilities)
            ],
            items: [
                NoteItem(id: "1", folderID: "1", title: bFile1.title ?? extractTitle(from: bFile1), excerpt: extractExcerpt(from: bFile1), icon: NoteIcon(systemImage: "doc.text", emoji: "✨"), modifiedAt: now, version: NoteVersion(rawValue: "b1-v1"), isArchived: false, isFavorite: false, capabilities: fullCapabilities),
                NoteItem(id: "2", folderID: "3", title: bFile2.title ?? extractTitle(from: bFile2), excerpt: extractExcerpt(from: bFile2), icon: NoteIcon(systemImage: "doc.text", emoji: nil), modifiedAt: now.addingTimeInterval(-900), version: NoteVersion(rawValue: "b2-v1"), isArchived: false, isFavorite: false, capabilities: fullCapabilities)
            ],
            documents: [
                "1": NoteSnapshot(file: bFile1, version: NoteVersion(rawValue: "b1-v1")),
                "2": NoteSnapshot(file: bFile2, version: NoteVersion(rawValue: "b2-v1"))
            ],
            comments: [:]
        )
        recountFolders(in: &betaStore)

        var baselines: [NoteScope: Data] = [:]
        if let raw = aFile1.block(id: "custom-1")?.json.serialized() {
            baselines[alphaScope] = raw
        }
        if let raw = bFile1.block(id: "custom-1")?.json.serialized() {
            baselines[betaScope] = raw
        }

        return ([alphaScope: alphaStore, betaScope: betaStore], baselines)
    }
}
