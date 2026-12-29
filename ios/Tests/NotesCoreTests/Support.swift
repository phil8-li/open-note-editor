import Foundation
import XCTest
@testable import NotesCore

enum Fixture {
    /// The fixture of the web package, read in place.
    static var web: Data {
        get throws {
            let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            return try Data(contentsOf: root.appendingPathComponent("test/fixtures/note-v0.2.0.json"))
        }
    }

    /// Chinese, emoji, a link, an attachment, unknown content, number forms and unknown keys. Synthetic.
    static let mixed = #"""
    {"format":"open-note-editor/note","zeta":{"b":1.0,"a":1e3},"schemaVersion":1,"title":"样例 🌱","blocks":[
    {"id":"m1","type":"heading","props":{"level":2,"futureProp":"kept"},"content":[{"type":"text","text":"计划 👩‍👩‍👧‍👦","styles":{}}],"children":[]},
    {"id":"m2","type":"paragraph","props":{},"content":[{"type":"text","text":"你好 👋🏽 见 ","styles":{"bold":true,"sparkle":3}},{"type":"link","href":"https://example.com/a/b","content":[{"type":"text","text":"链接","styles":{}}]},{"type":"mention","props":{"who":"Sam"}},{"type":"text","text":" 完","styles":{}}],"children":[{"id":"m2a","type":"bulletListItem","props":{},"content":"plain child","children":[]}]},
    {"id":"m3","type":"image","props":{"url":"https://example.com/x.png","name":"x.png","caption":"图"},"children":[]},
    {"id":"m4","type":"futureChart","payload":{"n":-0.50,"list":[1,2.0,null]},"content":{"odd":true},"children":[{"id":"m4a","type":"paragraph","content":"inside"}]},
    {"type":"paragraph","content":"no id","color":"#123"}
    ],"appliedOperations":["old-1"],"operationLedger":{"version":1,"documentId":"d","entries":[["old-1","0123456789abcdef0123456789abcdef"]]}}
    """#

    static func note(_ texts: String..., title: String? = nil) -> NoteFile {
        .new(title: title, blocks: texts.enumerated().map { paragraph("b\($0.offset + 1)", $0.element) })
    }
    static func paragraph(_ id: String, _ text: String, type: String = "paragraph", children: [NoteBlock] = []) -> NoteBlock {
        NoteBlock(id: id, type: type, content: .inline(text.isEmpty ? [] : [.text(text)]), children: children)
    }
}

let alpha = NoteScope(accountID: "acct-alpha", workspaceID: "main")
let beta = NoteScope(accountID: "acct-beta", workspaceID: "main")
func key(_ id: String = "1", _ scope: NoteScope = alpha) -> NoteDocumentKey { NoteDocumentKey(scope: scope, documentID: id) }
func noteVersion(_ text: String) -> NoteVersion { NoteVersion(rawValue: text) }
func caret(_ id: String, _ offset: Int) -> NoteSelection { NoteSelection(caret: NoteTextPosition(blockID: id, utf16Offset: offset)) }
func range(_ a: String, _ from: Int, _ b: String, _ to: Int) -> NoteSelection {
    NoteSelection(anchor: NoteTextPosition(blockID: a, utf16Offset: from), head: NoteTextPosition(blockID: b, utf16Offset: to))
}
func replaceText(_ id: String, _ from: Int, _ to: Int, _ expect: String, _ text: String) -> NoteOperation {
    .replaceText(id: id, cell: nil, from: from, to: to, expect: expect, text: text)
}

extension NoteFile {
    var texts: [String] { NoteEditorProjection(file: self).lines.map { $0.block.plainText ?? "<\($0.block.type)>" } }
    func text(_ id: String) -> String? { block(id: id)?.plainText }
    var allIDs: [String] {
        var ids: [String] = []
        NoteTree.visit(blocks) { block, _ in if let id = block.id { ids.append(id) } }
        return ids
    }
}

func applying(_ operations: [NoteOperation], to file: NoteFile, id wanted: String? = nil, file path: StaticString = #filePath, line: UInt = #line) throws -> NoteFile {
    var ledger = NoteOperationLedger()
    let id = wanted ?? (file.appliedOperations.contains("op") ? "op-\(file.appliedOperations.count)" : "op")
    let context = NoteOperationContext(scope: alpha, documentID: "1", baseVersion: noteVersion("v1"), operationID: .init(rawValue: id))
    switch try NoteOperationEngine.apply(operations, to: file, context: context, ledger: &ledger) {
    case .applied(let next, _): return next
    case .unchanged: return file
    default: XCTFail("not applied", file: path, line: line); return file
    }
}

/// Stops a call until the test lets it go on.
actor Gate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private(set) var arrivals = 0
    func pass() async {
        arrivals += 1
        if isOpen { return }
        await withCheckedContinuation { waiting.append($0) }
    }
    func open() {
        isOpen = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
    func arrived(_ count: Int = 1, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<2_000 where arrivals < count { try? await Task.sleep(for: .milliseconds(1)) }
        if arrivals < count { XCTFail("Nothing arrived at the gate", file: file, line: line) }
    }
}

/// A server in memory that applies each operation id once.
actor TestHost: NotesHost {
    let protection: @Sendable (NoteFile) -> NoteBlockProtection
    init(protection: @escaping @Sendable (NoteFile) -> NoteBlockProtection = { _ in .init() }) {
        self.protection = protection
    }
    @MainActor func blockProtection(for key: NoteDocumentKey, in file: NoteFile) -> NoteBlockProtection { protection(file) }

    var documents: [NoteDocumentKey: NoteSnapshot] = [:]
    var libraries: [NoteScope: NotesLibrary] = [:]
    var rights: NotesCapabilities = [.read, .edit, .create, .move, .archive, .restore, .share, .copyLink, .favorite, .attach, .format, .comment, .resolveComment]
    var itemRights: [String: NotesCapabilities] = [:]
    var applied: [NoteOperationID: NoteVersion] = [:]
    var writes: [NoteOperationContext] = []
    var savedFiles: [NoteFile] = []
    var mutations: [(NoteItemMutation, [NoteOperationContext])] = []
    var outcomes = 0
    var next = 100
    var isOffline = false
    /// Applies the write, and then loses the answer.
    var losesAnswer = false
    /// Loses the request itself.
    var losesRequest = false
    var hidesOutcome = false
    var saveGate: Gate?
    var rightsGate: Gate?
    var formatGate: Gate?
    var uploadGate: Gate?
    var commentGate: Gate?
    var loadGate: Gate?
    var authorizes = true
    var plan: NoteFormatPlan?
    var formatFailure: NoteFailure?
    var threads: [NoteCommentThread] = []
    var changes: [(NoteCommentChange, NoteOperationID)] = []
    var commentFailure: NoteFailure?
    var failing: Set<String> = []
    var created: [NoteOperationID: NoteItem] = [:]
    var createdFiles: [NoteFile] = []
    var createFailure: NoteFailure?
    /// Creates the note, and then loses the answer.
    var losesCreateAnswer = false
    var shares = 0
    var lost: (NoteFile, NoteOperationContext)?
    var deniesReads = false
    var commentVersions: [NoteVersion] = []

    func configure(_ change: @Sendable (isolated TestHost) -> Void) { change(self) }
    func put(_ file: NoteFile, _ version: NoteVersion, at key: NoteDocumentKey) { documents[key] = NoteSnapshot(file: file, version: version) }
    func put(_ library: NotesLibrary, in scope: NoteScope) { libraries[scope] = library }
    func newVersion() -> NoteVersion { next += 1; return NoteVersion(rawValue: "v\(next)") }

    private func online() throws { if isOffline { throw NoteFailure.offline } }

    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities {
        if let rightsGate { await rightsGate.pass() }
        try online()
        if case .note(let id) = target, let own = itemRights[id] { return own }
        return rights
    }
    func library(in scope: NoteScope) async throws -> NotesLibrary {
        try online()
        return libraries[scope] ?? NotesLibrary(folders: [], items: [], capabilities: rights)
    }
    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot {
        if let loadGate { await loadGate.pass() }
        try online()
        guard let document = documents[key] else { throw NoteFailure.notFound }
        return document
    }
    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult {
        if let saveGate { await saveGate.pass() }
        try online()
        if losesRequest {
            lost = (file, context)
            throw NoteFailure.timedOut
        }
        if let version = applied[context.operationID] { return .saved(version) }
        guard let current = documents[context.key] else { throw NoteFailure.notFound }
        if current.version != context.baseVersion { return .conflict(current) }
        let version = newVersion()
        documents[context.key] = NoteSnapshot(file: file, version: version)
        applied[context.operationID] = version
        writes.append(context)
        savedFiles.append(file)
        if losesAnswer { throw NoteFailure.timedOut }
        return .saved(version)
    }
    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome {
        try online()
        outcomes += 1
        if hidesOutcome { return .unknown }
        return applied[context.operationID].map { .applied($0) } ?? .notApplied
    }
    func createNote(in folderID: String?, scope: NoteScope, operationID: NoteOperationID, file: NoteFile) async throws -> NoteItem {
        try online()
        if let createFailure { throw createFailure }
        if let item = created[operationID] { return item }
        let item = NoteItem(id: "new-\(created.count + 1)", folderID: folderID, title: file.title ?? "", excerpt: "", icon: NoteIcon(),
                            modifiedAt: Date(timeIntervalSinceReferenceDate: 0), version: newVersion(), capabilities: rights)
        created[operationID] = item
        createdFiles.append(file)
        if losesCreateAnswer { throw NoteFailure.timedOut }
        return item
    }
    func mutate(_ mutation: NoteItemMutation, items: [NoteOperationContext]) async throws -> [NoteItemResult] {
        try online()
        mutations.append((mutation, items))
        return items.map { context in
            if failing.contains(context.documentID) { return NoteItemResult(context: context, result: .failure(.service(message: "busy"))) }
            let version = applied[context.operationID] ?? newVersion()
            applied[context.operationID] = version
            return NoteItemResult(context: context, result: .success(version))
        }
    }
    func shareLink(for target: NotesTarget, in scope: NoteScope) async throws -> NoteShareLink {
        shares += 1
        return NoteShareLink(url: URL(string: "https://example.com/share")!, audience: "Everyone in this workspace")
    }
    func uploadAttachment(_ upload: NoteAttachmentUpload) async throws -> NoteAttachment {
        if let uploadGate { await uploadGate.pass() }
        try online()
        return NoteAttachment(url: "https://example.com/file.png", name: "file.png", blockType: "image")
    }
    func authorizeFormat(_ request: NoteFormatRequest) async throws -> Bool { authorizes }
    func formatPlan(for request: NoteFormatRequest) async throws -> NoteFormatPlan {
        if let formatGate { await formatGate.pass() }
        if let formatFailure { throw formatFailure }
        return plan ?? NoteFormatPlan(blocks: request.sources.map { source in
            .init(id: source.id, segments: [NoteFormatSegment(text: source.text, kind: "bulletListItem", level: nil, headingBefore: nil)])
        })
    }
    func commentThreads(for key: NoteDocumentKey) async throws -> [NoteCommentThread] {
        if deniesReads { throw NoteFailure.permissionDenied }
        return threads
    }
    func commit(_ change: NoteCommentChange, context: NoteOperationContext) async throws -> [NoteCommentThread] {
        if let commentGate { await commentGate.pass() }
        changes.append((change, context.operationID))
        commentVersions.append(context.baseVersion)
        if let commentFailure { throw commentFailure }
        if case .create(let anchor, let text) = change {
            threads.append(NoteCommentThread(id: "t\(threads.count + 1)", anchor: anchor, comments: [
                NoteComment(id: "c\(threads.count + 1)", authorName: "Sam", isOwn: true, text: text, createdAt: Date(timeIntervalSinceReferenceDate: 0))
            ], isResolved: false))
        }
        return threads
    }
}

actor MemoryDrafts: NoteDraftStoring {
    var drafts: [NoteDocumentKey: NoteDraft] = [:]
    func save(_ draft: NoteDraft) { drafts[draft.key] = draft }
    func load(_ key: NoteDocumentKey) -> NoteDraft? { drafts[key] }
    func remove(_ key: NoteDocumentKey) { drafts[key] = nil }
    func keys(in scope: NoteScope) -> [NoteDocumentKey] { drafts.keys.filter { $0.scope == scope } }
}

/// A disk that is full or damaged.
actor BrokenDrafts: NoteDraftStoring {
    var isBroken = true
    var drafts: [NoteDocumentKey: NoteDraft] = [:]
    func repair() { isBroken = false }
    private func check() throws { if isBroken { throw CocoaError(.fileWriteOutOfSpace) } }
    func save(_ draft: NoteDraft) throws { try check(); drafts[draft.key] = draft }
    func load(_ key: NoteDocumentKey) throws -> NoteDraft? { drafts[key] }
    func remove(_ key: NoteDocumentKey) throws { try check(); drafts[key] = nil }
    func keys(in scope: NoteScope) throws -> [NoteDocumentKey] { [] }
}

@MainActor func openSession(_ host: TestHost, _ drafts: any NoteDraftStoring = MemoryDrafts(), _ key: NoteDocumentKey = key()) async -> NoteDocumentSession {
    let session = NoteDocumentSession(key: key, host: host, drafts: drafts)
    await session.load()
    return session
}

@MainActor func eventually(_ condition: @MainActor () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<2_000 {
        if condition() { return }
        try? await Task.sleep(for: .milliseconds(1))
    }
    XCTFail("The condition did not become true", file: file, line: line)
}

func item(_ id: String, folder: String? = nil, version text: String = "v1", archived: Bool = false,
          rights: NotesCapabilities = [.read, .edit, .move, .archive, .restore, .favorite]) -> NoteItem {
    NoteItem(id: id, folderID: folder, title: "Note \(id)", excerpt: "Excerpt \(id)", icon: NoteIcon(),
             modifiedAt: Date(timeIntervalSinceReferenceDate: 0), version: noteVersion(text), isArchived: archived, capabilities: rights)
}
