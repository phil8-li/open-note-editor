import Foundation
import NotesUI
import UIKit

/// What the demo can break on purpose. Also launch arguments with the same names.
enum DemoFault: String, CaseIterable, Identifiable, Sendable {
    case offline, timeout, revoked, conflict, stale, partial
    var id: String { rawValue }
    var label: String {
        switch self {
        case .offline: "Offline"
        case .timeout: "Lose the answer of the next save"
        case .revoked: "Take the rights away"
        case .conflict: "Change the note elsewhere before a save"
        case .stale: "Answer a format after 3 seconds"
        case .partial: "Refuse every second note of a batch"
        }
    }
}

/// A server in memory. Two accounts use the same ids for different notes. All content is synthetic.
actor DemoHost: NotesHost {
    static let alpha = NoteScope(accountID: "acct-alpha", workspaceID: "main")
    static let beta = NoteScope(accountID: "acct-beta", workspaceID: "main")

    private struct Entry { var file: NoteFile; var item: NoteItem }
    private var notes: [NoteDocumentKey: Entry] = [:]
    private var order: [NoteDocumentKey] = []
    private var threads: [NoteDocumentKey: [NoteCommentThread]] = [:]
    private var answers: [NoteOperationID: NoteVersion] = [:]
    private var created: [NoteOperationID: String] = [:]
    private var faults: Set<DemoFault>
    private var counter = 0

    private static let all: NotesCapabilities = [.read, .edit, .create, .move, .archive, .restore, .share, .copyLink, .favorite, .attach, .format, .dictate, .comment, .resolveComment]

    init(faults: Set<DemoFault> = []) {
        self.faults = faults
        for scope in [Self.alpha, Self.beta] {
            for (id, file, folder) in Self.samples(scope) {
                let key = NoteDocumentKey(scope: scope, documentID: id)
                let item = NoteItem(id: id, folderID: folder, title: file.title ?? "Block list", excerpt: Self.excerpt(file), icon: id == "1" ? NoteIcon(emoji: "🌱") : NoteIcon(),
                                    modifiedAt: Date(timeIntervalSince1970: 1_760_000_000), version: NoteVersion(rawValue: "\(scope.accountID)-\(id)-0"), capabilities: Self.all)
                notes[key] = Entry(file: file, item: item)
                order.append(key)
            }
        }
        let first = NoteDocumentKey(scope: Self.alpha, documentID: "1")
        threads[first] = [NoteCommentThread(id: "t1", anchor: NoteCommentAnchor(blockID: "intro", from: 0, to: 6, quote: "Water "), comments: [
            NoteComment(id: "c1", authorName: "Sam", isOwn: true, text: "Every day in summer?", createdAt: Date(timeIntervalSince1970: 1_760_000_000)),
            NoteComment(id: "c2", authorName: "Kim", isOwn: false, text: "Twice a week is enough.", createdAt: Date(timeIntervalSince1970: 1_760_003_600))
        ], isResolved: false)]
    }

    private static func samples(_ scope: NoteScope) -> [(String, NoteFile, String?)] {
        func text(_ id: String, _ text: String, _ type: String = "paragraph") -> NoteBlock { NoteBlock(id: id, type: type, content: .inline([.text(text)])) }
        let link = NoteInline.link(href: "https://example.com/garden", content: [.text("garden guide")])
        let unknown = NoteBlock(json: .object(NoteJSONObject([
            ("id", .string("future")), ("type", .string("futureChart")), ("payload", .object(NoteJSONObject([("scale", .number(NoteJSONNumber(literal: "1.0")))])))
        ])))
        if scope == beta {
            return [("1", .new(title: "Beta notes", blocks: [text("b", "This is the other account.")]), nil),
                    ("2", .new(title: "Beta list", blocks: [text("c", "Second note")]), "1")]
        }
        return [
            ("1", .new(title: "Garden plan 花园", blocks: [
                text("intro", "Water the beds in the morning. 早上浇水 👩‍🌾"),
                NoteBlock(id: "links", type: "paragraph", content: .inline([.text("Read the "), link, .text(" first.")])),
                NoteBlock(id: "todo", type: "checkListItem", content: .inline([.text("Buy seeds")])),
                NoteBlock(id: "photo", type: "image", props: NoteJSONObject([("name", .string("beds.png")), ("url", .string("https://example.com/beds.png"))]), content: .absent),
                unknown
            ]), nil),
            ("2", .new(title: "Weekly review", blocks: [text("t", "Topics"), text("p", "We talked about the new beds and the old fence. The fence needs paint.")]), "1"),
            ("3", .new(title: "Reading list", blocks: [text("r", "One book for each month", "bulletListItem")]), "2"),
            ("4", NoteFile(envelope: .blockArray, blocks: [text("k", "This note is a bare list of blocks, so its title is read only.")]), nil)
        ]
    }

    // MARK: demo controls

    func set(_ fault: DemoFault, _ isOn: Bool) { if isOn { faults.insert(fault) } else { faults.remove(fault) } }

    private func online() throws { if faults.contains(.offline) { throw NoteFailure.offline } }
    private func rights() -> NotesCapabilities { faults.contains(.revoked) ? [.read] : Self.all }
    private func next(_ key: NoteDocumentKey) -> NoteVersion {
        counter += 1
        return NoteVersion(rawValue: "\(key.scope.accountID)-\(key.documentID)-\(counter)")
    }
    private static func excerpt(_ file: NoteFile) -> String { file.blocks.compactMap(\.plainText).joined(separator: " ").replacingOccurrences(of: "\u{FFFC}", with: "") }

    // MARK: NotesHost

    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities {
        try online()
        if case .note(let id) = target, notes[NoteDocumentKey(scope: scope, documentID: id)]?.item.isArchived == true { return [.read, .restore, .favorite] }
        return rights()
    }

    func library(in scope: NoteScope) async throws -> NotesLibrary {
        try online()
        let items = order.filter { $0.scope == scope }.compactMap { notes[$0]?.item }.map { item in
            var item = item
            item.capabilities = rights()
            return item
        }
        let folders = [("1", "Projects"), ("2", "Ideas")].map { id, name in
            NoteFolder(id: id, name: name, icon: NoteIcon(systemImage: "folder"), noteCount: items.filter { $0.folderID == id && !$0.isArchived }.count, capabilities: rights())
        }
        return NotesLibrary(folders: folders, items: items, capabilities: rights())
    }

    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot {
        try online()
        guard let entry = notes[key] else { throw NoteFailure.notFound }
        return NoteSnapshot(file: entry.file, version: entry.item.version)
    }

    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult {
        try online()
        guard rights().contains(.edit) else { throw NoteFailure.permissionDenied }
        if let version = answers[context.operationID] { return .saved(version) }
        guard var entry = notes[context.key] else { throw NoteFailure.notFound }
        if faults.contains(.conflict) {
            faults.remove(.conflict)
            entry.file.blocks.append(NoteBlock(id: "elsewhere-\(counter)", type: "paragraph", content: .inline([.text("Added on another device")])))
            entry.item.version = next(context.key)
            notes[context.key] = entry
        }
        guard entry.item.version == context.baseVersion else { return .conflict(NoteSnapshot(file: entry.file, version: entry.item.version)) }
        let version = next(context.key)
        // Comments move with the text, so that a deleted place does not come back with other words.
        if let old = threads[context.key] {
            threads[context.key] = old.map { thread in
                var thread = thread
                thread.anchor = thread.anchor?.mapped(from: entry.file, to: file)
                return thread
            }
        }
        entry.file = file
        entry.item.version = version
        entry.item.modifiedAt = Date()
        if let title = file.title { entry.item.title = title }
        entry.item.excerpt = Self.excerpt(file)
        notes[context.key] = entry
        answers[context.operationID] = version
        if faults.contains(.timeout) {
            faults.remove(.timeout)
            throw NoteFailure.timedOut
        }
        return .saved(version)
    }

    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome {
        try online()
        return answers[context.operationID].map { .applied($0) } ?? .notApplied
    }

    func createNote(in folderID: String?, scope: NoteScope, operationID: NoteOperationID, file: NoteFile) async throws -> NoteItem {
        try online()
        guard rights().contains(.create) else { throw NoteFailure.permissionDenied }
        if let id = created[operationID], let entry = notes[NoteDocumentKey(scope: scope, documentID: id)] { return entry.item }
        let key = NoteDocumentKey(scope: scope, documentID: "new-\(created.count + 1)")
        let item = NoteItem(id: key.documentID, folderID: folderID, title: file.title ?? "", excerpt: Self.excerpt(file), icon: NoteIcon(), modifiedAt: Date(), version: next(key), capabilities: rights())
        notes[key] = Entry(file: file, item: item)
        order.insert(key, at: 0)
        created[operationID] = key.documentID
        return item
    }

    func mutate(_ mutation: NoteItemMutation, items: [NoteOperationContext]) async throws -> [NoteItemResult] {
        try online()
        return items.enumerated().map { index, context in
            func failed(_ failure: NoteFailure) -> NoteItemResult { NoteItemResult(context: context, result: .failure(failure)) }
            if let version = answers[context.operationID] { return NoteItemResult(context: context, result: .success(version)) }
            guard var entry = notes[context.key] else { return failed(.notFound) }
            if faults.contains(.revoked) { return failed(.permissionDenied) }
            if faults.contains(.partial), index % 2 == 1 { return failed(.service(message: "The server is busy")) }
            if entry.item.version != context.baseVersion { return failed(.stale) }
            switch mutation {
            case .move(let folder): entry.item.folderID = folder
            case .archive: entry.item.isArchived = true
            case .restore: entry.item.isArchived = false
            case .favorite(let value): entry.item.isFavorite = value
            }
            entry.item.version = next(context.key)
            notes[context.key] = entry
            answers[context.operationID] = entry.item.version
            return NoteItemResult(context: context, result: .success(entry.item.version))
        }
    }

    func shareLink(for target: NotesTarget, in scope: NoteScope) async throws -> NoteShareLink {
        try online()
        let path = switch target {
        case .library, .collection(.allNotes): "all"
        case .collection(.archive): "archive"
        case .collection(.folder(let id)): "folder/\(id)"
        case .collection(.note(let id, _)), .note(let id): "note/\(id)"
        }
        return NoteShareLink(url: URL(string: "https://example.com/share/\(scope.accountID)/\(path)")!, audience: "Everyone in the workspace \(scope.workspaceID)")
    }

    func uploadAttachment(_ upload: NoteAttachmentUpload) async throws -> NoteAttachment {
        try await Task.sleep(for: .seconds(1))
        try online()
        let name = upload.fileURL.lastPathComponent
        return NoteAttachment(url: "https://example.com/files/\(upload.context.operationID.rawValue)", name: name, blockType: upload.contentType.hasPrefix("image/") ? "image" : "file")
    }

    func authorizeFormat(_ request: NoteFormatRequest) async throws -> Bool { await DemoConsent.ask() }

    /// A few fixed rules on this device. No text leaves the app, and no model runs.
    func formatPlan(for request: NoteFormatRequest) async throws -> NoteFormatPlan {
        if faults.contains(.stale) { try await Task.sleep(for: .seconds(3)) }
        try online()
        return NoteFormatPlan(blocks: request.sources.map { source in
            let isLabel = source.kind == "paragraph" && source.text.count <= 30 && !".!?。".contains(source.text.last ?? " ")
            if isLabel { return .init(id: source.id, segments: [NoteFormatSegment(text: source.text, kind: "heading", level: 2, headingBefore: nil)]) }
            if source.kind == "paragraph", let cut = source.text.range(of: ". ") {
                return .init(id: source.id, segments: [
                    NoteFormatSegment(text: String(source.text[..<cut.upperBound]), kind: "paragraph", level: nil, headingBefore: nil),
                    NoteFormatSegment(text: String(source.text[cut.upperBound...]), kind: "paragraph", level: nil, headingBefore: nil)
                ])
            }
            let isHeading = source.kind == "heading"
            return .init(id: source.id, segments: [NoteFormatSegment(text: source.text, kind: source.kind, level: isHeading ? 2 : nil, headingBefore: nil)])
        })
    }

    func commentThreads(for key: NoteDocumentKey) async throws -> [NoteCommentThread] {
        try online()
        return threads[key] ?? []
    }

    func commit(_ change: NoteCommentChange, context: NoteOperationContext) async throws -> [NoteCommentThread] {
        try online()
        guard let entry = notes[context.key] else { throw NoteFailure.notFound }
        guard rights().contains(.comment), !entry.item.isArchived else { throw NoteFailure.permissionDenied }
        if answers[context.operationID] != nil { return threads[context.key] ?? [] }
        var list = threads[context.key] ?? []
        // Rights, then the answer of a repeated call, then the version: a place is only right for the text that it names.
        guard entry.item.version == context.baseVersion else { throw NoteFailure.stale }
        if case .create(let anchor?, _) = change {
            guard let block = entry.file.block(id: anchor.blockID) else { throw NoteFailure.stale }
            var text = block.plainText
            if let cell = anchor.cell, case .table(let table) = block.content { text = table[cell].map(NoteInlineText.plain) }
            guard let length = text?.utf16.count, anchor.from >= 0, anchor.from <= anchor.to, anchor.to <= length else { throw NoteFailure.stale }
        }
        let threadID: String? = switch change {
        case .create: nil
        case .reply(let id, _), .edit(let id, _, _), .delete(let id, _), .setResolved(let id, _): id
        }
        if let threadID, !list.contains(where: { $0.id == threadID }) { throw NoteFailure.notFound }
        func comment(_ text: String) -> NoteComment { NoteComment(id: "own-\(counter)", authorName: "Sam", isOwn: true, text: text, createdAt: Date()) }
        counter += 1
        switch change {
        case .create(let anchor, let text): list.append(NoteCommentThread(id: "thread-\(counter)", anchor: anchor, comments: [comment(text)], isResolved: false))
        case .reply(let id, let text): if let at = list.firstIndex(where: { $0.id == id }) { list[at].comments.append(comment(text)) }
        case .edit(let id, let commentID, let text):
            if let at = list.firstIndex(where: { $0.id == id }), let place = list[at].comments.firstIndex(where: { $0.id == commentID }) { list[at].comments[place].text = text }
        case .delete(let id, let commentID):
            if let at = list.firstIndex(where: { $0.id == id }) {
                list[at].comments.removeAll { $0.id == commentID }
                if list[at].comments.isEmpty { list.remove(at: at) }
            }
        case .setResolved(let id, let value): if let at = list.firstIndex(where: { $0.id == id }) { list[at].isResolved = value }
        }
        threads[context.key] = list
        answers[context.operationID] = NoteVersion(rawValue: "comment")
        return list
    }
}

/// The review sheet is already open when this question comes, so it goes on top of what is shown.
@MainActor enum DemoConsent {
    static func ask() async -> Bool {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = scene?.keyWindow?.rootViewController
        try? await Task.sleep(for: .milliseconds(600))
        while let next = top?.presentedViewController { top = next }
        guard let top else { return false }
        return await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: "Format with fixed rules?", message: "This demo formats on this device. No text is sent.", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { _ in continuation.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in continuation.resume(returning: true) })
            top.present(alert, animated: true)
        }
    }
}
