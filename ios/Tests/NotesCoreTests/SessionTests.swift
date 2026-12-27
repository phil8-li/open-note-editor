import Foundation
import XCTest
@testable import NotesCore

/// E02, E03, E12-E14: accounts, saves whose answer is lost, restarts and conflicts.
@MainActor final class SessionTests: XCTestCase {
    private func host(_ file: NoteFile = Fixture.note("one", "two"), at key: NoteDocumentKey = key()) async -> TestHost {
        let host = TestHost()
        await host.put(file, noteVersion("v1"), at: key)
        return host
    }

    func testSaveIsOneWriteWithOneID() async throws {
        let host = await host()
        let session = await openSession(host)
        XCTAssertEqual(session.state, .clean)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        XCTAssertEqual(session.state, .dirty)
        await session.save()
        XCTAssertEqual(session.state, .clean)
        XCTAssertEqual(session.version, noteVersion("v101"))
        let writes = await host.writes, files = await host.savedFiles
        XCTAssertEqual(writes.count, 1)
        XCTAssertEqual(writes[0].baseVersion, noteVersion("v1"))
        XCTAssertEqual(files[0].appliedOperations, [writes[0].operationID.rawValue])
        XCTAssertEqual(session.file, files[0])
        await session.save()
        let count = await host.writes.count
        XCTAssertEqual(count, 1)
    }

    func testTwoAccountsWithTheSameNoteID() async throws {
        let host = await host(Fixture.note("alpha"))
        await host.put(Fixture.note("beta"), noteVersion("v1"), at: key("1", beta))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let drafts = NoteOfflineDraftStore(directory: directory)
        let a = await openSession(host, drafts), b = await openSession(host, drafts, key("1", beta))
        try a.apply([replaceText("b1", 0, 5, "alpha", "ALPHA")])
        await a.close()
        let kept = try await drafts.load(key()), other = try await drafts.load(key("1", beta))
        XCTAssertEqual(kept?.file.text("b1"), "ALPHA")
        XCTAssertNil(other)
        XCTAssertEqual(b.file.text("b1"), "beta")
        let alphaKeys = try await drafts.keys(in: alpha), betaKeys = try await drafts.keys(in: beta)
        XCTAssertEqual(alphaKeys, [key()])
        XCTAssertEqual(betaKeys, [])
        // The draft of the second account does not replace the one of the first.
        try b.apply([replaceText("b1", 0, 4, "beta", "BETA")])
        await b.close()
        let first = try await drafts.load(key()), second = try await drafts.load(key("1", beta))
        XCTAssertEqual(first?.file.text("b1"), "ALPHA")
        XCTAssertEqual(second?.file.text("b1"), "BETA")
        // Paths show no id, and separators in ids do not mix two accounts.
        let tricky = NoteDocumentKey(scope: .init(accountID: "a/b", workspaceID: "c"), documentID: "../x")
        let near = NoteDocumentKey(scope: .init(accountID: "a", workspaceID: "b/c"), documentID: "../x")
        try await drafts.save(NoteDraft(key: tricky, base: nil, file: Fixture.note("t"), pendingOperationID: nil, updatedAt: Date()))
        let nearDraft = try await drafts.load(near)
        XCTAssertNil(nearDraft)
        let paths = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)!.allObjects.map { "\($0)" }
        XCTAssertFalse(paths.contains { $0.contains("acct") })
    }

    func testDraftFileKeepsEverything() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = NoteOfflineDraftStore(directory: directory)
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8)), web = try NoteDocumentCodec.decode(Fixture.web)
        let draft = NoteDraft(key: key(), base: NoteSnapshot(file: web, version: noteVersion("v1")), file: file, pendingOperationID: .init(rawValue: "p"), updatedAt: Date())
        try await store.save(draft)
        let read = try await NoteOfflineDraftStore(directory: directory).load(key())
        XCTAssertEqual(read, draft)
        try await store.remove(key())
        let gone = try await store.load(key())
        XCTAssertNil(gone)
    }

    func testLostAnswerIsAskedForBeforeARetry() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        await host.configure { $0.losesAnswer = true; $0.hidesOutcome = true }
        await session.save()
        guard case .pendingConfirmation(let id) = session.state else { return XCTFail("\(session.state)") }
        await session.retry()
        XCTAssertEqual(session.state, .pendingConfirmation(id))
        try session.apply([replaceText("b2", 0, 3, "two", "2")])
        XCTAssertEqual(session.state, .pendingConfirmation(id))
        await host.configure { $0.losesAnswer = false; $0.hidesOutcome = false }
        await session.retry()
        // The first write counted once. What was typed later is still to be saved.
        XCTAssertEqual(session.state, .dirty)
        XCTAssertEqual(session.version, noteVersion("v101"))
        await session.save()
        XCTAssertEqual(session.state, .clean)
        let writes = await host.writes
        XCTAssertEqual(writes.map(\.operationID).first, id)
        XCTAssertEqual(writes.count, 2)
        XCTAssertEqual(writes[1].baseVersion, noteVersion("v101"))
        let text = await host.documents[key()]?.file.texts
        XCTAssertEqual(text, ["1", "2"])
    }

    func testLostRequestIsSentAgainWithItsIDAndItsPayload() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        await host.configure { $0.losesRequest = true }
        await session.save()
        guard case .pendingConfirmation(let id) = session.state else { return XCTFail() }
        try session.apply([replaceText("b2", 0, 3, "two", "2")])
        await host.configure { $0.losesRequest = false }
        await session.save()
        let writes = await host.writes, files = await host.savedFiles
        XCTAssertEqual(writes.map(\.operationID), [id])
        XCTAssertEqual(files[0].texts, ["1", "two"])
        XCTAssertEqual(session.state, .dirty)
        XCTAssertEqual(session.file.texts, ["1", "2"])
    }

    func testOfflineKeepsTheSameIDUntilTheTextChanges() async throws {
        let host = await host()
        let drafts = MemoryDrafts()
        let session = await openSession(host, drafts)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        await host.configure { $0.isOffline = true }
        await session.save()
        guard case .failed(let id, .offline) = session.state else { return XCTFail() }
        await session.save()
        XCTAssertEqual(session.state, .failed(id, .offline))
        await session.flushDraft()
        let draft = await drafts.load(key())
        XCTAssertEqual(draft?.file.text("b1"), "1")
        await host.configure { $0.isOffline = false }
        await session.retry()
        let writes = await host.writes
        XCTAssertEqual(writes.map(\.operationID), [id])
        XCTAssertEqual(session.state, .clean)
        let left = await drafts.load(key())
        XCTAssertNil(left)
    }

    func testTypingDuringASaveStaysDirty() async throws {
        let host = await host()
        let gate = Gate()
        await host.configure { $0.saveGate = gate }
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        let save = Task { await session.save() }
        await gate.arrived()
        try session.apply([replaceText("b2", 0, 3, "two", "2")])
        await session.save()   // Only one at a time.
        await gate.open()
        await save.value
        XCTAssertEqual(session.state, .dirty)
        XCTAssertEqual(session.file.texts, ["1", "2"])
        let saved = await host.savedFiles
        XCTAssertEqual(saved.map(\.texts), [["1", "two"]])
    }

    func testAnswerAfterCloseIsDropped() async throws {
        let host = await host()
        let gate = Gate(), drafts = MemoryDrafts()
        await host.configure { $0.saveGate = gate }
        let session = await openSession(host, drafts)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        let save = Task { await session.save() }
        await gate.arrived()
        await session.close()
        let before = session.state
        await gate.open()
        await save.value
        XCTAssertEqual(session.state, before)
        XCTAssertEqual(session.version, noteVersion("v1"))
        XCTAssertThrowsError(try session.apply([.remove(ids: ["b1"])]))
        // The next start finds out that the save arrived.
        let draft = await drafts.load(key())
        XCTAssertNotNil(draft?.pendingOperationID)
        await host.configure { $0.saveGate = nil }
        let again = await openSession(host, drafts)
        XCTAssertEqual(again.state, .clean)
        XCTAssertEqual(again.file.text("b1"), "1")
    }

    func testCloseDuringLoadIsDropped() async {
        let host = await host()
        let gate = Gate()
        await host.configure { $0.loadGate = gate }
        let session = NoteDocumentSession(key: key(), host: host, drafts: MemoryDrafts())
        let load = Task { await session.load() }
        await gate.arrived()
        await session.close()
        await gate.open()
        await load.value
        XCTAssertNil(session.version)
        XCTAssertEqual(session.file.blocks, [])
    }

    func testOfflineRestartThenServerConflict() async throws {
        let host = await host()
        let drafts = MemoryDrafts()
        let first = await openSession(host, drafts)
        try first.apply([replaceText("b1", 0, 3, "one", "mine")])
        await host.configure { $0.isOffline = true }
        await first.close()

        let offline = await openSession(host, drafts)
        XCTAssertEqual(offline.state, .dirty)
        XCTAssertEqual(offline.file.text("b1"), "mine")
        await offline.close()

        await host.configure { $0.isOffline = false }
        await host.put(Fixture.note("theirs", "two"), noteVersion("v2"), at: key())
        let session = await openSession(host, drafts)
        guard case .conflict(let conflict) = session.state else { return XCTFail("\(session.state)") }
        XCTAssertEqual(conflict.local.text("b1"), "mine")
        XCTAssertEqual(conflict.server.file.text("b1"), "theirs")
        XCTAssertEqual(conflict.base?.file.text("b1"), "one")
        XCTAssertThrowsError(try session.apply([.remove(ids: ["b1"])]))
        let writes = await host.writes.count
        XCTAssertEqual(writes, 0)

        await session.resolveConflict(.keepLocal)
        XCTAssertEqual(session.state, .clean)
        let saved = await host.documents[key()]?.file.text("b1")
        XCTAssertEqual(saved, "mine")
    }

    func testConflictAtSaveAndTheOtherChoices() async throws {
        for choice in [NoteConflictChoice.keepServer, .saveLocalAsCopy] {
            let host = await host()
            let session = await openSession(host)
            try session.apply([replaceText("b1", 0, 3, "one", "mine")])
            await host.put(Fixture.note("theirs"), noteVersion("v2"), at: key())
            await session.save()
            guard case .conflict = session.state else { return XCTFail() }
            let kept = await host.documents[key()]?.file.text("b1")
            XCTAssertEqual(kept, "theirs")   // Never overwritten.
            if choice == .saveLocalAsCopy {
                await host.configure { $0.createFailure = .offline }
                await session.resolveConflict(choice)
                XCTAssertEqual(session.copyFailure, .offline)
                guard case .conflict = session.state else { return XCTFail() }
                await host.configure { $0.createFailure = nil }
            }
            await session.resolveConflict(choice)
            XCTAssertEqual(session.state, .clean)
            XCTAssertEqual(session.file.text("b1"), "theirs")
            let copies = await host.createdFiles
            XCTAssertEqual(copies.map { $0.text("b1") }, choice == .saveLocalAsCopy ? ["mine"] : [])
        }
    }

    func testRightsAreAskedAgainBeforeEachWrite() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        await host.configure { $0.rights = [.read] }
        await session.save()
        guard case .failed(_, .permissionDenied) = session.state else { return XCTFail() }
        XCTAssertFalse(session.isEditable)
        XCTAssertEqual(session.file.text("b1"), "1")
        let writes = await host.writes.count
        XCTAssertEqual(writes, 0)
    }

    func testReadOnlyReasons() async throws {
        let host = await host()
        await host.configure { $0.rights = [.read] }
        let reader = await openSession(host)
        XCTAssertEqual(reader.state, .readOnly(.permission))
        XCTAssertThrowsError(try reader.apply([.remove(ids: ["b1"])])) { XCTAssertEqual($0 as? NoteFailure, .permissionDenied) }
        await host.configure { $0.rights = [.read, .restore] }
        let archived = await openSession(host)
        XCTAssertEqual(archived.state, .readOnly(.archived))
        await host.configure { $0.rights = [.read, .edit] }
        await host.put(try NoteDocumentCodec.decode(Data(#"{"format":"open-note-editor/note","schemaVersion":9,"blocks":[]}"#.utf8)), noteVersion("v9"), at: key())
        let newer = await openSession(host)
        XCTAssertEqual(newer.state, .readOnly(.newerFormat))
        await host.configure { $0.rights = [] }
        let stranger = await openSession(host)
        guard case .failed(_, .permissionDenied) = stranger.state else { return XCTFail() }
        XCTAssertEqual(stranger.file.blocks, [])
    }

    func testUndoSteps() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 3, 3, "", "a")], coalesce: true)
        try session.apply([replaceText("b1", 4, 4, "", "b")], coalesce: true)
        try session.apply([.update(id: "b2", blockType: "heading", props: nil)])
        try session.apply([replaceText("b1", 5, 5, "", "c")], coalesce: true)
        XCTAssertEqual(session.revision, 5)
        session.undo()
        XCTAssertEqual(session.file.text("b1"), "oneab")
        session.undo()
        XCTAssertEqual(session.file.block(id: "b2")?.type, "paragraph")
        session.undo()
        XCTAssertEqual(session.file.text("b1"), "one")
        XCTAssertFalse(session.canUndo)
        session.redo(); session.redo(); session.redo()
        XCTAssertEqual(session.file.text("b1"), "oneabc")
        XCTAssertFalse(session.canRedo)
        session.undo()
        try session.apply([.remove(ids: ["b2"])])
        XCTAssertFalse(session.canRedo)
    }

    func testTitle() async throws {
        let host = await host(Fixture.note("one", title: "Old"))
        let session = await openSession(host)
        let revision = session.revision
        try session.setTitle("N")
        try session.setTitle("New")
        XCTAssertEqual(session.revision, revision + 2)
        session.undo()
        XCTAssertEqual(session.file.title, "Old")
        XCTAssertFalse(session.canUndo)
        try session.setTitle("")
        await session.save()
        let saved = await host.documents[key()]?.file
        XCTAssertEqual(saved?.title, "")
        await host.put(NoteFile(envelope: .blockArray, blocks: []), noteVersion("w"), at: key())
        let array = await openSession(host)
        XCTAssertThrowsError(try array.setTitle("x"))
        await host.configure { $0.rights = [.read] }
        let reader = await openSession(host)
        XCTAssertThrowsError(try reader.setTitle("x"))
    }

    func testCompositionHoldsSaveAndUndo() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "1")])
        session.composition.setComposing(true)
        await session.save()
        session.undo()
        XCTAssertEqual(session.file.text("b1"), "1")
        var writes = await host.writes.count
        XCTAssertEqual(writes, 0)
        session.composition.setComposing(false)
        XCTAssertEqual(session.file.text("b1"), "one")   // The undo ran.
        await eventually { session.state == .clean }
        writes = await host.writes.count
        XCTAssertEqual(writes, 1)
    }

    func testWorkInsideOfSettledWorkRunsAtOnce() async throws {
        let gate = NoteCompositionGate()
        var log: [Int] = []
        gate.setComposing(true)
        gate.whenSettled {
            log.append(1)
            gate.whenSettled { log.append(2) }
            log.append(3)
            gate.setComposing(true)
            gate.whenSettled { log.append(6) }
            log.append(4)
        }
        gate.whenSettled { log.append(5) }
        gate.setComposing(false)
        XCTAssertEqual(log, [1, 2, 3, 4], "The rest waits for the new composition")
        gate.setComposing(false)
        XCTAssertEqual(log, [1, 2, 3, 4, 5, 6])
    }

    func testCompositionGateOrderAndCancel() {
        let gate = NoteCompositionGate()
        var log: [Int] = []
        gate.whenSettled { log.append(0) }
        gate.setComposing(true)
        gate.whenSettled { log.append(1); gate.setComposing(true) }
        gate.whenSettled { log.append(2) }
        XCTAssertEqual(log, [0])
        gate.setComposing(false)
        XCTAssertEqual(log, [0, 1])
        gate.setComposing(false)
        XCTAssertEqual(log, [0, 1, 2])
        gate.setComposing(true)
        gate.whenSettled { log.append(3) }
        gate.cancelAll()
        gate.setComposing(false)
        XCTAssertEqual(log, [0, 1, 2])
    }

    func testDetailModelSavesByItselfAndOnLeaving() async throws {
        let host = await host()
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .milliseconds(5))
        var saved: [NoteVersion] = []
        detail.onSaved = { _, version, _ in saved.append(version) }
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "1")])
        await eventually { saved.last == noteVersion("v101") }
        XCTAssertEqual(detail.session.state, .clean)
        try detail.session.apply([replaceText("b1", 0, 1, "1", "I")])
        await detail.finish()
        XCTAssertEqual(saved.last, noteVersion("v102"))
        XCTAssertTrue(detail.session.isClosed)
        let text = await host.documents[key()]?.file.text("b1")
        XCTAssertEqual(text, "I")
    }

    func testLeavingDuringASaveKeepsWhatWasTypedAfterIt() async throws {
        let host = await host()
        let gate = Gate()
        await host.configure { $0.saveGate = gate }
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60))
        var saved: [NoteVersion] = []
        detail.onSaved = { _, version, _ in saved.append(version) }
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "1")])
        let save = Task { await detail.save() }
        await gate.arrived()
        try detail.session.apply([replaceText("b2", 0, 3, "two", "2")])
        let finish = Task { await detail.finish() }
        await gate.open()
        await save.value
        await finish.value
        let texts = await host.documents[key()]?.file.texts, writes = await host.writes.count
        XCTAssertEqual(texts, ["1", "2"])
        XCTAssertEqual(writes, 2)
        XCTAssertEqual(saved.last, noteVersion("v102"))
    }

    func testPauseEndsATypingStep() async throws {
        let session = await openSession(await host())
        try session.apply([replaceText("b1", 3, 3, "", "a")], coalesce: true)
        session.endTypingStep()
        try session.apply([replaceText("b1", 4, 4, "", "b")], coalesce: true)
        session.undo()
        XCTAssertEqual(session.file.text("b1"), "onea")
    }
}
