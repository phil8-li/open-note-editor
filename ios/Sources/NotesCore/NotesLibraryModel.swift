import Foundation
import Observation

public enum NotesSortOrder: String, CaseIterable, Hashable, Sendable { case host, modified, title }

/// The collections of one account. Every change is checked, sent once for each note, and answered with one feedback.
@MainActor @Observable public final class NotesLibraryModel {
    public enum Phase: Equatable { case idle, loading, loaded, failed(NoteFailure) }

    public let scope: NoteScope
    public private(set) var library: NotesLibrary?
    public private(set) var phase: Phase = .idle
    public private(set) var batch = NoteBatchState()
    public private(set) var isSelecting = false
    public private(set) var isWorking = false
    public private(set) var isCreating = false
    public private(set) var isClosed = false
    public var query = ""
    public var favoritesOnly = false
    public var sortOrder: NotesSortOrder = .host

    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored public var strings: NotesStrings
    @ObservationIgnored public var onFeedback: @MainActor (NotesFeedback) -> Void
    /// Waits until open notes among these ids are saved, so that their version is the newest one.
    @ObservationIgnored public var settle: @MainActor (Set<String>) async -> Void = { _ in }
    /// An open note learns the version that a mutation of the list produced.
    @ObservationIgnored public var versionChanged: @MainActor (_ id: String, _ old: NoteVersion, _ new: NoteVersion) -> Void = { _, _, _ in }
    @ObservationIgnored private var generation: UInt64 = 0
    /// What each failed change was. Another change in between does not alter it.
    @ObservationIgnored private var sentMutations: [NoteOperationID: NoteItemMutation] = [:]
    /// A new note whose answer was lost, for each folder.
    @ObservationIgnored private var pendingCreates: [NotesRoute: NoteOperationID] = [:]

    public init(scope: NoteScope, host: any NotesHost, strings: NotesStrings = NotesStrings(),
                onFeedback: @escaping @MainActor (NotesFeedback) -> Void = { _ in }) {
        self.scope = scope
        self.host = host
        self.strings = strings
        self.onFeedback = onFeedback
    }

    // MARK: reading

    public func load() async {
        guard !isClosed else { return }
        generation += 1
        let mine = generation
        if library == nil { phase = .loading }
        do {
            let result = try await host.library(in: scope)
            guard mine == generation, !isClosed else { return }
            library = result
            phase = .loaded
        } catch {
            guard mine == generation, !isClosed else { return }
            let failure = NoteFailure.from(error)
            if failure == .permissionDenied {
                library = nil   // Nothing of a closed account stays on the screen.
                endSelection()
            }
            if library == nil { phase = .failed(failure) }
        }
    }

    public func item(_ id: String) -> NoteItem? { library?.items.first { sameBytes($0.id, id) } }
    public func folder(_ id: String) -> NoteFolder? { library?.folders.first { sameBytes($0.id, id) } }

    public func title(of route: NotesRoute) -> String {
        switch route {
        case .allNotes: strings.allNotes
        case .archive: strings.archive
        case .folder(let id): folder(id)?.name ?? strings.folders
        case .note(let id, _): item(id)?.title ?? ""
        }
    }

    public func capabilities(of route: NotesRoute) -> NotesCapabilities {
        switch route {
        case .allNotes, .archive: library?.capabilities ?? []
        case .folder(let id): folder(id)?.capabilities ?? []
        case .note(let id, _): item(id)?.capabilities ?? []
        }
    }

    public func items(in route: NotesRoute) -> [NoteItem] {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var result = (library?.items ?? []).filter { item in
            guard item.capabilities.contains(.read) else { return false }
            switch route {
            case .allNotes: guard !item.isArchived else { return false }
            case .archive: guard item.isArchived else { return false }
            case .folder(let id): guard !item.isArchived, sameBytes(item.folderID, id) else { return false }
            case .note: return false
            }
            if favoritesOnly, !item.isFavorite { return false }
            return words.isEmpty || item.title.localizedCaseInsensitiveContains(words) || item.excerpt.localizedCaseInsensitiveContains(words)
        }
        switch sortOrder {
        case .host: break
        case .modified: result.sort { $0.modifiedAt > $1.modifiedAt }
        case .title: result.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        }
        return result
    }

    public func sort(by order: NotesSortOrder) {
        guard sortOrder != order else { return }
        sortOrder = order
        let name = switch order {
        case .host: strings.sortHost
        case .modified: strings.sortModified
        case .title: strings.sortTitle
        }
        send(.info, String(format: strings.sortedBy, name))
    }

    // MARK: selection

    public func beginSelection(with id: String? = nil) {
        isSelecting = true
        if let id, !batch.selection.contains(id) { batch.toggle(id) }
    }
    public func endSelection() {
        isSelecting = false
        batch.clear()
        sentMutations = [:]
    }
    public func toggle(_ id: String) { batch.toggle(id) }

    /// True when a selected note can have the change. The host decides again when it is sent.
    public func canPerform(_ mutation: NoteItemMutation, on ids: Set<String>) -> Bool {
        !isWorking && ids.contains { id in item(id).map { Self.applies(mutation, to: $0) && $0.capabilities.contains(mutation.capability) } ?? false }
    }
    private static func applies(_ mutation: NoteItemMutation, to item: NoteItem) -> Bool {
        switch mutation {
        case .archive: !item.isArchived
        case .restore: item.isArchived
        case .move(let folder): !item.isArchived && !sameBytes(item.folderID, folder)
        case .favorite(let value): item.isFavorite != value
        }
    }

    // MARK: changes

    public func perform(_ mutation: NoteItemMutation, on ids: Set<String>) async {
        guard !isWorking, !isClosed, !ids.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        await settle(ids)
        guard !isClosed else { return }
        let contexts = (library?.items ?? []).filter { item in ids.contains { sameBytes($0, item.id) } && Self.applies(mutation, to: item) }.map {
            NoteOperationContext(scope: scope, documentID: $0.id, baseVersion: $0.version, operationID: .make())
        }
        guard !contexts.isEmpty else { return }
        await send(mutation, contexts)
    }

    /// Only the failed notes, with their first operation ids.
    public func retryFailed() async {
        guard !isWorking, !isClosed, !batch.failedContexts.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        var groups: [(NoteItemMutation, [NoteOperationContext])] = []
        for context in batch.failedContexts {
            guard let mutation = sentMutations[context.operationID] else { continue }
            if let index = groups.firstIndex(where: { $0.0 == mutation }) { groups[index].1.append(context) } else { groups.append((mutation, [context])) }
        }
        for (mutation, contexts) in groups where !isClosed { await send(mutation, contexts) }
    }

    private func send(_ mutation: NoteItemMutation, _ contexts: [NoteOperationContext]) async {
        let before = Dictionary(contexts.compactMap { context in item(context.documentID).map { (ByteKey($0.id), $0) } }, uniquingKeysWith: { first, _ in first })
        for context in contexts { sentMutations[context.operationID] = mutation }
        let results = await checkedMutate(mutation, contexts)
        guard !isClosed else { return }
        let done = take(mutation, results)
        if isSelecting || results.count > done.count { batch.finish(results) }
        for context in done { sentMutations[context.operationID] = nil }
        let failed = results.count - done.count
        if failed > 0 {
            // The failed notes stay selected, so that a retry finds them.
            isSelecting = true
        } else if isSelecting, batch.selection.isEmpty {
            endSelection()
        }
        report(mutation, done, failed: results.compactMap { if case .failure(let failure) = $0.result { failure } else { nil } }, before)
    }

    /// Asks for the rights of each note directly before the write.
    private func checkedMutate(_ mutation: NoteItemMutation, _ contexts: [NoteOperationContext]) async -> [NoteItemResult] {
        var refused: [NoteOperationID: NoteFailure] = [:]
        for context in contexts {
            do {
                let granted = try await host.capabilities(for: .note(id: context.documentID), in: scope)
                if !granted.contains([.read, mutation.capability]) { refused[context.operationID] = .permissionDenied }
            } catch { refused[context.operationID] = .from(error) }
            if isClosed { return [] }
        }
        let allowed = contexts.filter { refused[$0.operationID] == nil }
        var answers: [NoteOperationID: Result<NoteVersion, NoteFailure>] = [:]
        if !allowed.isEmpty {
            do {
                for result in try await host.mutate(mutation, items: allowed) { answers[result.context.operationID] = result.result }
            } catch {
                for context in allowed { answers[context.operationID] = .failure(.from(error)) }
            }
        }
        // An answer that is missing is no success.
        return contexts.map { context in
            NoteItemResult(context: context, result: refused[context.operationID].map { .failure($0) } ?? answers[context.operationID] ?? .failure(.timedOut))
        }
    }

    private func take(_ mutation: NoteItemMutation, _ results: [NoteItemResult]) -> [NoteOperationContext] {
        generation += 1   // A list that was asked for before this change is old.
        if phase == .loading { phase = library == nil ? .idle : .loaded }
        var done: [NoteOperationContext] = []
        for result in results {
            guard case .success(let version) = result.result else { continue }
            let old = result.context
            done.append(NoteOperationContext(scope: old.scope, documentID: old.documentID, baseVersion: version, operationID: old.operationID))
            versionChanged(old.documentID, old.baseVersion, version)
            guard let index = library?.items.firstIndex(where: { sameBytes($0.id, old.documentID) }) else { continue }
            library?.items[index].version = version
            switch mutation {
            case .move(let folder):
                count(library?.items[index].folderID, -1)
                library?.items[index].folderID = folder
                count(folder, 1)
            case .archive:
                library?.items[index].isArchived = true
                count(library?.items[index].folderID, -1)
            case .restore:
                library?.items[index].isArchived = false
                count(library?.items[index].folderID, 1)
            case .favorite(let value): library?.items[index].isFavorite = value
            }
        }
        return done
    }

    private func count(_ folderID: String?, _ change: Int) {
        guard let folderID, var folders = library?.folders, let index = folders.firstIndex(where: { sameBytes($0.id, folderID) }) else { return }
        folders[index].noteCount = max(0, folders[index].noteCount + change)
        library?.folders = folders
    }

    private func report(_ mutation: NoteItemMutation, _ done: [NoteOperationContext], failed: [NoteFailure], _ before: [ByteKey: NoteItem]) {
        let undo = done.first.map { first in
            NotesUndoOperation(context: first, lifetime: .scope, label: strings.undo) { [weak self] in await self?.undo(mutation, done, before) }
        }
        if !failed.isEmpty {
            let isOnlyOne = done.isEmpty && failed.count == 1
            send(.error, isOnlyOne ? strings.text(for: failed[0]) : strings.filled(strings.partialFailure, failed.count, failed.count + done.count), undo)
            return
        }
        let many = done.count > 1
        let message: String
        switch mutation {
        case .archive: message = many ? strings.count(strings.archivedMany, done.count) : strings.archivedOne
        case .restore: message = many ? strings.count(strings.restoredMany, done.count) : strings.restoredOne
        case .move: message = many ? strings.count(strings.movedMany, done.count) : strings.movedOne
        case .favorite(let value): message = value ? strings.favorited : strings.unfavorited
        }
        send(.success, message, undo)
    }

    private func send(_ kind: NotesFeedback.Kind, _ message: String, _ undo: NotesUndoOperation? = nil) {
        onFeedback(NotesFeedback(id: UUID(), kind: kind, message: message, undoOperation: undo))
    }

    /// Nothing happens after an account change. A note that changed since then stays as it is.
    private func undo(_ mutation: NoteItemMutation, _ done: [NoteOperationContext], _ before: [ByteKey: NoteItem]) async {
        guard !isClosed else { return }
        await settle(Set(done.map(\.documentID)))
        guard !isClosed else { return }
        let current = done.filter { item($0.documentID)?.version == $0.baseVersion }
        guard current.count == done.count else { send(.error, strings.undoExpired); return }

        var groups: [(NoteItemMutation, [NoteOperationContext])] = []
        for context in current {
            let reverse: NoteItemMutation
            switch mutation {
            case .archive: reverse = .restore
            case .restore: reverse = .archive
            case .favorite(let value): reverse = .favorite(!value)
            case .move: reverse = .move(toFolderID: before[ByteKey(context.documentID)]?.folderID)
            }
            let next = NoteOperationContext(scope: scope, documentID: context.documentID, baseVersion: context.baseVersion, operationID: .make())
            if let index = groups.firstIndex(where: { $0.0 == reverse }) { groups[index].1.append(next) } else { groups.append((reverse, [next])) }
        }
        var failures: [NoteFailure] = []
        for (reverse, contexts) in groups {
            let results = await checkedMutate(reverse, contexts)
            guard !isClosed else { return }
            _ = take(reverse, results)
            failures += results.compactMap { if case .failure(let failure) = $0.result { failure } else { nil } }
        }
        if let failure = failures.first { send(.error, failure == .stale ? strings.undoExpired : strings.text(for: failure)) }
        else { send(.info, strings.undone) }
    }

    // MARK: new notes and links

    /// Nil when it did not work. A retry uses the same operation id, so no second note appears.
    public func createNote(in folderID: String?) async -> NoteItem? {
        guard !isCreating, !isClosed else { return nil }
        isCreating = true
        defer { isCreating = false }
        let place: NotesRoute = folderID.map { .folder(id: $0) } ?? .allNotes
        let id = pendingCreates[place] ?? .make()
        pendingCreates[place] = id
        do {
            let target: NotesTarget = folderID.map { .collection(.folder(id: $0)) } ?? .library
            guard try await host.capabilities(for: target, in: scope).contains(.create) else { throw NoteFailure.permissionDenied }
            guard !isClosed else { return nil }
            let item = try await host.createNote(in: folderID, scope: scope, operationID: id, file: .new(title: ""))
            guard !isClosed else { return nil }
            pendingCreates[place] = nil
            generation += 1
            if self.item(item.id) == nil {
                library?.items.insert(item, at: 0)
                count(item.folderID, 1)
            }
            return item
        } catch {
            guard !isClosed else { return nil }
            switch NoteFailure.known(error) {
            case .timedOut?, .cancelled?, nil: break   // The note may be there. The same id finds it.
            default: pendingCreates[place] = nil
            }
            send(.error, strings.text(for: .from(error)))
            return nil
        }
    }

    /// `right` is `.share` for sharing and `.copyLink` for a copy of the address.
    public func shareLink(for target: NotesTarget, right: NotesCapabilities = .share) async -> NoteShareLink? {
        guard !isClosed else { return nil }
        do {
            guard try await host.capabilities(for: target, in: scope).contains([.read, right]) else { throw NoteFailure.permissionDenied }
            guard !isClosed else { return nil }
            let link = try await host.shareLink(for: target, in: scope)
            return isClosed ? nil : link
        } catch {
            if !isClosed { send(.error, strings.text(for: .from(error))) }
            return nil
        }
    }

    /// A save of an open note.
    public func noteSaved(_ id: String, version: NoteVersion, file: NoteFile) {
        guard !isClosed, let index = library?.items.firstIndex(where: { sameBytes($0.id, id) }), library?.items[index].version != version else { return }
        generation += 1
        library?.items[index].version = version
        library?.items[index].modifiedAt = Date()
        if let title = file.title { library?.items[index].title = title }
        library?.items[index].excerpt = Self.excerpt(of: file)
    }

    static func excerpt(of file: NoteFile, limit: Int = 200) -> String {
        var parts: [String] = []
        var length = 0
        for line in NoteEditorProjection(file: file).lines where line.length > 0 {
            guard let text = line.block.plainText else { continue }
            parts.append(text)
            length += line.length
            if length >= limit { break }
        }
        return String(parts.joined(separator: " ").replacingOccurrences(of: "\u{FFFC}", with: "").prefix(limit))
    }

    /// On a change of the account. Late answers and old undo actions do nothing.
    public func close() {
        isClosed = true
        generation += 1
        library = nil
        batch.clear()
        isSelecting = false
        phase = .idle
    }
}
