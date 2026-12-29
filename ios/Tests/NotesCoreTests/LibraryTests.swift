import Foundation
import XCTest
@testable import NotesCore

/// E05-E07, E15, E16, E24, E26: collections, batches, attachments and undo.
@MainActor final class LibraryTests: XCTestCase {
    private var feedback: [NotesFeedback] = []
    private let strings = NotesStrings()

    private func model(_ items: [NoteItem], scope: NoteScope = alpha) async -> (NotesLibraryModel, TestHost) {
        let host = TestHost()
        await host.put(NotesLibrary(folders: ["1", "2"].map { NoteFolder(id: $0, name: "Folder \($0)", icon: NoteIcon(), noteCount: 1, capabilities: [.read, .create, .share]) },
                                    items: items, capabilities: [.read, .create, .share]), in: scope)
        let model = NotesLibraryModel(scope: scope, host: host) { [weak self] in self?.feedback.append($0) }
        await model.load()
        return (model, host)
    }

    func testRoutesOfFoldersAndNotesDoNotMix() async {
        XCTAssertNotEqual(NotesRoute.folder(id: "1"), .note(id: "1", parentFolderID: nil))
        var state = NotesNavigationState(root: .folder(id: "1"), path: [.note(id: "1", parentFolderID: "1")])
        XCTAssertEqual(state.activeCollection, .folder(id: "1"))
        XCTAssertEqual(state.current, .note(id: "1", parentFolderID: "1"))
        state.path = [.archive, .note(id: "1", parentFolderID: nil)]
        XCTAssertEqual(state.activeCollection, .archive)
        let (model, _) = await model([item("1", folder: "1"), item("2", folder: "2"), item("3"), item("4", archived: true)])
        XCTAssertEqual(model.items(in: .allNotes).map(\.id), ["1", "2", "3"])
        XCTAssertEqual(model.items(in: .folder(id: "1")).map(\.id), ["1"])
        XCTAssertEqual(model.items(in: .archive).map(\.id), ["4"])
        model.query = "note 2"
        XCTAssertEqual(model.items(in: .allNotes).map(\.id), ["2"])
    }

    func testArchiveAndUndoOnce() async throws {
        let (model, host) = await model([item("1"), item("2")])
        await model.perform(.archive, on: ["1"])
        XCTAssertEqual(model.items(in: .allNotes).map(\.id), ["2"])
        XCTAssertEqual(feedback.count, 1)
        let undo = try XCTUnwrap(feedback[0].undoOperation)
        XCTAssertEqual(undo.lifetime, .scope)
        XCTAssertEqual(undo.context.baseVersion, model.item("1")?.version)
        async let first: Void = undo.perform()
        async let second: Void = undo.perform()
        _ = await (first, second)
        XCTAssertEqual(model.items(in: .allNotes).map(\.id), ["1", "2"])
        XCTAssertEqual(feedback.map(\.message), [strings.archivedOne, strings.undone])
        XCTAssertNil(feedback[1].undoOperation)
        let mutations = await host.mutations
        XCTAssertEqual(mutations.map(\.0), [.archive, .restore])
        XCTAssertEqual(mutations[1].1[0].baseVersion, undo.context.baseVersion)
    }

    func testOldUndoDoesNotTouchANewerMove() async throws {
        let (model, host) = await model([item("1", folder: "1")])
        await model.perform(.move(toFolderID: "2"), on: ["1"])
        await model.perform(.move(toFolderID: nil), on: ["1"])
        await feedback[0].undoOperation?.perform()
        XCTAssertNil(model.item("1")?.folderID)
        XCTAssertEqual(feedback.last?.message, strings.undoExpired)
        await feedback[1].undoOperation?.perform()
        XCTAssertEqual(model.item("1")?.folderID, "2")
        let count = await host.mutations.count
        XCTAssertEqual(count, 3)
    }

    func testUndoAfterAnAccountChangeDoesNothing() async throws {
        let (model, host) = await model([item("1")])
        await model.perform(.archive, on: ["1"])
        model.close()
        await feedback[0].undoOperation?.perform()
        XCTAssertEqual(feedback.count, 1)
        let count = await host.mutations.count
        XCTAssertEqual(count, 1)
        XCTAssertNil(model.library)
    }

    func testUndoChecksTheRightAgain() async throws {
        let (model, host) = await model([item("1")])
        await model.perform(.archive, on: ["1"])
        await host.configure { $0.itemRights["1"] = [.read] }
        await feedback[0].undoOperation?.perform()
        XCTAssertEqual(feedback.last?.message, strings.permissionDenied)
        XCTAssertEqual(model.item("1")?.isArchived, true)
    }

    func testPartialFailureRetriesOnlyTheFailedNotes() async throws {
        let (model, host) = await model([item("1", folder: "1"), item("2"), item("3"), item("4")])
        await host.configure { $0.failing = ["2"]; $0.itemRights["3"] = [.read] }
        model.beginSelection()
        for id in ["1", "2", "3", "4"] { model.toggle(id) }
        await model.perform(.move(toFolderID: "2"), on: model.batch.selection)
        XCTAssertEqual(model.batch.selection, ["2", "3"])
        XCTAssertEqual(model.batch.failed, ["2": .service(message: "busy"), "3": .permissionDenied])
        XCTAssertEqual(model.item("1")?.folderID, "2")
        XCTAssertNil(model.item("2")?.folderID)
        XCTAssertTrue(model.isSelecting)
        XCTAssertEqual(feedback.last?.kind, .error)
        await host.configure { $0.failing = []; $0.itemRights = [:] }
        await model.retryFailed()
        XCTAssertFalse(model.isSelecting)
        let mutations = await host.mutations
        XCTAssertEqual(mutations.count, 2)
        XCTAssertEqual(mutations[0].1.map(\.documentID), ["1", "2", "4"])   // Note 3 had no right, and was never sent.
        XCTAssertEqual(mutations[1].1.map(\.documentID).sorted(), ["2", "3"])
        XCTAssertTrue(mutations[1].1.contains(mutations[0].1[1]))           // The same operation id.
        XCTAssertEqual(model.items(in: .folder(id: "2")).count, 4)
        await feedback.last?.undoOperation?.perform()
        XCTAssertEqual(model.items(in: .folder(id: "2")).map(\.id), ["1", "4"])
    }

    func testBatchState() {
        var batch = NoteBatchState()
        batch.toggle("a"); batch.toggle("b"); batch.toggle("c"); batch.toggle("c")
        func context(_ id: String) -> NoteOperationContext { .init(scope: alpha, documentID: id, baseVersion: noteVersion("v"), operationID: .init(rawValue: "op-" + id)) }
        batch.finish([.init(context: context("a"), result: .success(noteVersion("w"))), .init(context: context("b"), result: .failure(.offline))])
        XCTAssertEqual(batch.selection, ["b"])
        XCTAssertEqual(batch.failed, ["b": .offline])
        XCTAssertEqual(batch.failedContexts, [context("b")])
        batch.toggle("b")
        XCTAssertEqual(batch, NoteBatchState())
    }

    func testCreateTwiceIsOneNote() async throws {
        let (model, host) = await model([])
        await host.configure { $0.createFailure = .timedOut }
        let none = await model.createNote(in: "1")
        XCTAssertNil(none)
        await host.configure { $0.createFailure = nil }
        let note = await model.createNote(in: "1")
        XCTAssertEqual(note?.folderID, "1")
        XCTAssertEqual(model.items(in: .folder(id: "1")).count, 1)
        XCTAssertEqual(model.folder("1")?.noteCount, 2)
        let files = await host.createdFiles
        XCTAssertEqual(files.count, 1)
        XCTAssertEqual(files[0].blocks, [])
    }

    func testShareNamesTheAudience() async throws {
        let (model, host) = await model([])
        let link = await model.shareLink(for: .collection(.folder(id: "1")))
        XCTAssertEqual(link?.audience, "Everyone in this workspace")
        await host.configure { $0.rights = [.read] }
        let none = await model.shareLink(for: .library)
        XCTAssertNil(none)
        XCTAssertEqual(feedback.last?.message, strings.permissionDenied)
    }

    func testSavedNoteUpdatesItsCard() async throws {
        let (model, host) = await model([item("1")])
        await host.put(Fixture.note("one", title: "Old"), noteVersion("v1"), at: key())
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60))
        detail.onSaved = { model.noteSaved($0, version: $1, file: $2) }
        await detail.open()
        try detail.session.setTitle("New")
        try detail.session.apply([replaceText("b1", 0, 3, "one", "text")])
        model.settle = { _ in await detail.finish() }
        await model.perform(.archive, on: ["1"])
        XCTAssertEqual(model.item("1")?.title, "New")
        XCTAssertEqual(model.item("1")?.excerpt, "text")
        // The archive named the version of that save.
        let writes = await host.writes.count, archive = await host.mutations.last?.1[0].baseVersion, saved = detail.session.version
        XCTAssertEqual(writes, 1)
        XCTAssertEqual(archive, saved)
    }

    /// E24: a page that manages notes has no command that changes text.
    func testNoFormatCommandOnCollections() async {
        let (model, _) = await model([item("1"), item("2", archived: true)])
        for route in [NotesRoute.allNotes, .archive, .folder(id: "1")] {
            for selecting in [false, true] {
                if selecting { model.beginSelection(with: "1") } else { model.endSelection() }
                let ids = Set(NotesCommands.collection(route, model: model, strings: strings).flatMap(\.commands).map(\.id))
                XCTAssertFalse(ids.isEmpty)
                XCTAssertTrue(ids.isDisjoint(with: NotesCommandID.textFormat), "\(ids)")
            }
        }
    }

    func testDetailBarOrder() async {
        let host = TestHost()
        await host.put(Fixture.note("one"), noteVersion("v1"), at: key())
        let session = await openSession(host)
        let ids = NotesCommands.detail(session: session, isFormatOpen: false, isFormatting: false, strings: strings).flatMap(\.commands).map(\.id)
        XCTAssertEqual(ids, ["insert", "format", "auto-format", "comments", "undo", "redo"])
        session.selection = range("b1", 0, "b1", 3)
        let panel = NotesCommands.formatPanel(session: session, pending: nil, strings: strings).flatMap(\.commands)
        XCTAssertEqual(Set(panel.map(\.id)).count, panel.count)
        XCTAssertEqual(panel.first { $0.id == NotesCommandID.body }?.selection, .on)
    }

    // MARK: attachments

    private func attachments() async -> (NoteAttachmentModel, NoteDocumentSession, TestHost, Gate) {
        let host = TestHost(), gate = Gate()
        await host.put(Fixture.note("one", "two"), noteVersion("v1"), at: key())
        await host.configure { $0.uploadGate = gate }
        let session = await openSession(host)
        session.selection = caret("b1", 0)
        return (NoteAttachmentModel(session: session, host: host), session, host, gate)
    }
    private let url = URL(fileURLWithPath: "/tmp/example.png")

    func testProtectedExcerptIncludesNestedText() {
        let file = NoteFile.new(blocks: [
            NoteBlock(id: "future", type: "future", children: [Fixture.paragraph("child", "inside")]),
            Fixture.paragraph("last", "outside")
        ])
        XCTAssertEqual(NotesLibraryModel.excerpt(of: file), "inside outside")
    }

    func testProtectedAttachmentRefusedBeforeUpload() async {
        let host = TestHost(), gate = Gate()
        await gate.open()
        await host.configure { $0.uploadGate = gate }
        let file = NoteFile.new(blocks: [
            NoteBlock(id: "future", type: "future", children: [Fixture.paragraph("child", "inside")]),
            Fixture.paragraph("empty", "")
        ])
        await host.put(file, noteVersion("v1"), at: key())
        var strings = NotesStrings(), messages: [String] = []
        strings.protectedBlock = "Locked"
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), strings: strings) { messages.append($0.message) }
        await detail.session.load()
        detail.session.blockProtection = .init(ids: ["empty"])
        var ended = 0
        for id in ["child", "empty"] {
            detail.session.selection = caret(id, 0)
            detail.attachments.add(fileURL: url, contentType: "image/png") { ended += 1 }
        }
        await eventually { ended == 2 }
        let count = await gate.arrivals
        XCTAssertEqual(count, 0)
        XCTAssertEqual(messages, ["Locked", "Locked"])
        XCTAssertEqual(detail.session.file, file)
    }

    func testProtectedAttachmentWhileAuthorizingNeverUploads() async {
        let (model, session, host, upload) = await attachments()
        let rights = Gate()
        await upload.open()
        await host.configure { $0.rightsGate = rights }
        var failures: [NoteFailure] = []
        model.onFailure = { failures.append($0) }
        model.add(fileURL: url, contentType: "image/png")
        await rights.arrived()
        session.blockProtection = .init(ids: ["b1"])
        await rights.open()
        await eventually { model.uploads.isEmpty }
        let count = await upload.arrivals
        XCTAssertEqual(count, 0)
        XCTAssertEqual(failures, [.service(message: NotesStrings().protectedBlock)])
    }

    func testProtectedAttachmentDuringUploadGoesAfterRoot() async {
        let host = TestHost(), gate = Gate()
        let root = Fixture.paragraph("root", "parent", children: [Fixture.paragraph("child", "")])
        await host.put(.new(blocks: [root, Fixture.paragraph("last", "end")]), noteVersion("v1"), at: key())
        await host.configure { $0.uploadGate = gate }
        let session = await openSession(host)
        let model = NoteAttachmentModel(session: session, host: host)
        session.selection = caret("child", 0)
        model.onFailure = { _ in XCTFail("Upload was lost") }
        model.add(fileURL: url, contentType: "image/png")
        await gate.arrived()
        session.blockProtection = .init(ids: ["root", "child"])
        await gate.open()
        await eventually { model.uploads.isEmpty }
        XCTAssertEqual(session.file.blocks.first, root)
        XCTAssertEqual(session.file.blocks[1].props["url"], .string("https://example.com/file.png"))
        XCTAssertEqual(session.file.blocks.last?.id, "last")
    }

    func testAttachmentGoesBehindItsBlock() async throws {
        let (model, session, _, gate) = await attachments()
        var ended = 0
        model.add(fileURL: url, contentType: "image/png") { ended += 1 }
        await gate.arrived()
        try session.apply([replaceText("b1", 0, 0, "", "x")])
        await gate.open()
        await eventually { model.uploads.isEmpty && ended == 1 }
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "image", "paragraph"])
        XCTAssertEqual(session.file.blocks[1].props["url"], .string("https://example.com/file.png"))
    }

    func testAttachmentStopsWhenItsBlockOrTheRightIsGone() async throws {
        for revoke in [false, true] {
            let (model, session, host, gate) = await attachments()
            var failures: [NoteFailure] = [], ended = 0
            model.onFailure = { failures.append($0) }
            model.add(fileURL: url, contentType: "image/png") { ended += 1 }
            await gate.arrived()
            if revoke { await host.configure { $0.rights = [.read, .edit] } } else { try session.apply([.remove(ids: ["b1"])]) }
            await gate.open()
            await eventually { ended == 1 }
            XCTAssertEqual(failures, [revoke ? .permissionDenied : .cancelled])
            XCTAssertTrue(model.uploads.isEmpty)
            XCTAssertFalse(session.file.blocks.contains { $0.type == "image" })
        }
    }
}
