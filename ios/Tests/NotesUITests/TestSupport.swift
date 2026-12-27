import Foundation
import XCTest
@testable import NotesUI

/// The package re-exports its core, also where there is no UIKit.
final class ExportTests: XCTestCase {
    func testCoreIsReExported() throws {
        XCTAssertEqual(NoteDocumentCodec.schemaVersion, 1)
        XCTAssertEqual(NotesStrings().undo, "Undo")
    }
}

let testScope = NoteScope(accountID: "acct-alpha", workspaceID: "main")
let testKey = NoteDocumentKey(scope: testScope, documentID: "1")

actor UIHost: NotesHost {
    var snapshot: NoteSnapshot
    var rights: NotesCapabilities = [.read, .edit, .create, .move, .archive, .restore, .favorite, .comment, .resolveComment, .format]
    var version = 1
    var isOffline = false
    func setOffline(_ value: Bool) { isOffline = value }
    init(_ file: NoteFile) { snapshot = NoteSnapshot(file: file, version: NoteVersion(rawValue: "v1")) }

    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities { rights }
    func library(in scope: NoteScope) async throws -> NotesLibrary {
        NotesLibrary(folders: [NoteFolder(id: "1", name: "Plans", icon: NoteIcon(systemImage: "folder"), noteCount: 0, capabilities: rights)],
                     items: [NoteItem(id: "1", folderID: nil, title: "First", excerpt: "one", icon: NoteIcon(emoji: "🌱"), modifiedAt: Date(timeIntervalSinceReferenceDate: 0),
                                      version: snapshot.version, capabilities: rights)], capabilities: rights)
    }
    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot { snapshot }
    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult {
        if isOffline { throw NoteFailure.offline }
        version += 1
        snapshot = NoteSnapshot(file: file, version: NoteVersion(rawValue: "v\(version)"))
        return .saved(snapshot.version)
    }
    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome { .notApplied }
    func mutate(_ mutation: NoteItemMutation, items: [NoteOperationContext]) async throws -> [NoteItemResult] {
        version += 1
        let next = NoteVersion(rawValue: "v\(version)")
        return items.map { NoteItemResult(context: $0, result: .success(next)) }
    }
}

actor UIDrafts: NoteDraftStoring {
    func save(_ draft: NoteDraft) {}
    func load(_ key: NoteDocumentKey) -> NoteDraft? { nil }
    func remove(_ key: NoteDocumentKey) {}
    func keys(in scope: NoteScope) -> [NoteDocumentKey] { [] }
}

/// A full disk.
actor FullDisk: NoteDraftStoring {
    func save(_ draft: NoteDraft) throws { throw NoteFailure.service(message: "full") }
    func load(_ key: NoteDocumentKey) -> NoteDraft? { nil }
    func remove(_ key: NoteDocumentKey) {}
    func keys(in scope: NoteScope) -> [NoteDocumentKey] { [] }
}

func paragraph(_ id: String, _ text: String, type: String = "paragraph") -> NoteBlock {
    NoteBlock(id: id, type: type, content: .inline(text.isEmpty ? [] : [.text(text)]))
}
