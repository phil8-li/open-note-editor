import Foundation
import XCTest
@testable import NotesCore

/// Defects that a review found.
@MainActor final class ReviewRegressionTests: XCTestCase {
    private let composed = "\u{e9}", decomposed = "e\u{301}"

    // MARK: identity

    func testIDsAreBytes() async throws {
        XCTAssertNotEqual(key(composed), key(decomposed))
        XCTAssertNotEqual(NoteScope(accountID: composed, workspaceID: "w"), .init(accountID: decomposed, workspaceID: "w"))
        XCTAssertNotEqual(noteVersion(composed), noteVersion(decomposed))
        XCTAssertNotEqual(NotesRoute.folder(id: composed), .folder(id: decomposed))
        XCTAssertNotEqual(NoteTextPosition(blockID: composed, utf16Offset: 0), .init(blockID: decomposed, utf16Offset: 0))
        XCTAssertEqual(Set([NoteOperationID(rawValue: composed), .init(rawValue: decomposed)]).count, 2)

        let host = TestHost()
        await host.put(NotesLibrary(folders: [], items: [item(composed), item(decomposed)], capabilities: [.read]), in: alpha)
        let model = NotesLibraryModel(scope: alpha, host: host)
        await model.load()
        await model.perform(.archive, on: [composed])
        let ids = await host.mutations.flatMap(\.1).map { Array($0.documentID.utf8) }
        XCTAssertEqual(ids, [Array(composed.utf8)])
    }

    // MARK: engine

    func testNothingIsLostInAProtectedTarget() throws {
        let file = try NoteDocumentCodec.decode(Data(#"[7,{"id":"odd","type":"paragraph","children":{"x":1}},{"id":"u","type":"future","props":7},{"id":"p","type":"paragraph"}]"#.utf8))
        for target in [file.blocks[0].id!, "odd"] {
            XCTAssertThrowsError(try applying([.move(ids: ["p"], place: .inside(target))], to: file)) { XCTAssertEqual(($0 as? NoteOperationError)?.code, .protectedBlock) }
        }
        XCTAssertThrowsError(try applying([.update(id: "u", blockType: nil, props: NoteJSONObject([("a", .null)]))], to: file))
    }

    func testMarkInAParentDoesNotTouchAChildWithoutAnID() throws {
        let file = try NoteDocumentCodec.decode(Data(#"[{"id":"p","type":"paragraph","content":"one","children":[{"type":"paragraph","content":"two"}]}]"#.utf8))
        let child = file.blocks[0].children[0]
        let next = try applying(NoteEditing.operations(for: NotesCommandID.bold, in: file, selection: range("p", 0, "p", 3)), to: file)
        XCTAssertEqual(next.blocks[0].children[0].json.serialized(), child.json.serialized())
        XCTAssertEqual(next.blocks[0].children[0].id, child.id)
    }

    func testCodeKeepsUnknownStyles() throws {
        let file = try NoteDocumentCodec.decode(Data(#"[{"id":"p","type":"paragraph","content":[{"type":"text","text":"one","styles":{"bold":true,"sparkle":3,"textColor":"red"}}]}]"#.utf8))
        let next = try applying(NoteEditing.operations(for: NotesCommandID.code, in: file, selection: range("p", 0, "p", 3)), to: file)
        guard case .text(_, let styles)? = next.blocks[0].inlineItems?[0].kind else { return XCTFail() }
        XCTAssertEqual(styles.json, NoteJSONObject([("sparkle", .number(.init(3))), ("code", .bool(true))]))
    }

    func testLargestListNumber() throws {
        let file = try NoteDocumentCodec.decode(Data(#"[{"id":"a","type":"numberedListItem","props":{"start":9223372036854775807}},{"id":"b","type":"numberedListItem"}]"#.utf8))
        XCTAssertEqual(NoteEditorProjection(file: file).lines.map(\.ordinal), [Int.max, Int.max])
    }

    // MARK: saves across a restart

    private func host() async -> TestHost {
        let host = TestHost()
        await host.put(Fixture.note("one", "two"), noteVersion("v1"), at: key())
        return host
    }

    /// Sends A, types B, and starts again.
    private func restart(_ host: TestHost, _ drafts: MemoryDrafts, undo: Bool = false) async throws -> (NoteDocumentSession, NoteOperationID) {
        let first = await openSession(host, drafts)
        try first.apply([replaceText("b1", 0, 3, "one", "A")])
        await first.save()
        guard case .pendingConfirmation(let id) = first.state else { throw NoteFailure.stale }
        if undo { first.undo() } else { try first.apply([replaceText("b2", 0, 3, "two", "B")]) }
        await first.close()
        await host.configure { $0.losesRequest = false; $0.losesAnswer = false }
        return (await openSession(host, drafts), id)
    }

    func testRestartSendsTheFirstPayloadWithTheFirstID() async throws {
        let host = await host()
        await host.configure { $0.losesRequest = true }
        let (session, id) = try await restart(host, MemoryDrafts())
        XCTAssertEqual(session.state, .pendingConfirmation(id))
        await session.save()
        var files = await host.savedFiles
        XCTAssertEqual(files.map(\.texts), [["A", "two"]])
        XCTAssertEqual(session.state, .dirty)
        await session.save()
        files = await host.savedFiles
        let ids = await host.writes.map(\.operationID)
        XCTAssertEqual(files.last?.texts, ["A", "B"])
        XCTAssertEqual(ids[0], id)
        XCTAssertNotEqual(ids[1], id)
    }

    func testRestartKeepsTheRecordOfAConfirmedSave() async throws {
        let host = await host()
        await host.configure { $0.losesAnswer = true }
        let (session, id) = try await restart(host, MemoryDrafts())
        XCTAssertEqual(session.state, .dirty)
        await session.save()
        let file = await host.documents[key()]?.file
        XCTAssertEqual(file?.texts, ["A", "B"])
        XCTAssertEqual(file?.appliedOperations.first, id.rawValue)
        XCTAssertEqual(file?.appliedOperations.count, 2)
    }

    func testAnUnresolvedSaveIsNotForgottenWhenTheTextIsBack() async throws {
        let host = await host()
        await host.configure { $0.losesRequest = true }
        let (session, id) = try await restart(host, MemoryDrafts(), undo: true)
        // The text is the one of the server, but the first save can still arrive.
        XCTAssertEqual(session.state, .pendingConfirmation(id))
    }

    func testReloadDoesNotReplaceWhatWasTypedMeanwhile() async throws {
        let host = await host()
        let session = await openSession(host)
        let gate = Gate()
        await host.configure { $0.loadGate = gate }
        let load = Task { await session.load() }
        await gate.arrived()
        try session.apply([replaceText("b1", 0, 3, "one", "mine")])
        await gate.open()
        await load.value
        XCTAssertEqual(session.file.text("b1"), "mine")
        XCTAssertTrue(session.canUndo)
        XCTAssertEqual(session.state, .dirty)
    }

    func testRightsKnownBeforeTheNetworkIsLostStay() async throws {
        let host = await host()
        let drafts = MemoryDrafts()
        let first = await openSession(host, drafts)
        try first.apply([replaceText("b1", 0, 3, "one", "mine")])
        await first.close()
        let gate = Gate()
        await host.configure { $0.rights = [.read]; $0.loadGate = gate }
        let session = NoteDocumentSession(key: key(), host: host, drafts: drafts)
        let load = Task { await session.load() }
        await gate.arrived()
        await host.configure { $0.isOffline = true }
        await gate.open()
        await load.value
        XCTAssertFalse(session.isEditable)
        XCTAssertEqual(session.state, .readOnly(.permission))
        let kept = await drafts.load(key())
        XCTAssertEqual(kept?.file.text("b1"), "mine")
    }

    func testCopyOfASecondConflictIsASecondNote() async throws {
        let host = await host()
        let session = await openSession(host)
        func conflict(_ text: String, _ next: String) async throws {
            try session.apply([replaceText("b1", 0, session.file.text("b1")!.utf16.count, session.file.text("b1")!, text)])
            await host.put(Fixture.note("theirs", "two"), noteVersion(next), at: key())
            await session.save()
            guard case .conflict = session.state else { return XCTFail() }
        }
        try await conflict("first", "w1")
        await host.configure { $0.losesCreateAnswer = true }
        await session.resolveConflict(.saveLocalAsCopy)
        XCTAssertEqual(session.copyFailure, .timedOut)
        await session.resolveConflict(.keepServer)
        await host.configure { $0.losesCreateAnswer = false }
        try await conflict("second", "w2")
        await session.resolveConflict(.saveLocalAsCopy)
        let copies = await host.createdFiles.map { $0.text("b1") }
        XCTAssertEqual(copies, ["first", "second"])
    }

    // MARK: drafts that cannot be written

    func testTextStaysOpenWhenNeitherServerNorDiskTakesIt() async throws {
        let host = await host()
        let drafts = BrokenDrafts()
        let detail = NoteDetailModel(key: key(), host: host, drafts: drafts, autosaveDelay: .seconds(60))
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "only here")])
        await host.configure { $0.isOffline = true }
        let isFinished = await detail.finish()
        XCTAssertFalse(isFinished)
        XCTAssertFalse(detail.session.isClosed)
        XCTAssertNotNil(detail.session.draftFailure)
        XCTAssertEqual(detail.session.file.text("b1"), "only here")
        await drafts.repair()
        let second = await detail.finish()
        XCTAssertTrue(second)
        let kept = await drafts.drafts[key()]?.file.text("b1")
        XCTAssertEqual(kept, "only here")
    }

    /// The disk is still full, but the network is back when the person leaves the note again.
    func testLeavingAgainSendsAFailedSaveAgain() async throws {
        let host = await host()
        let detail = NoteDetailModel(key: key(), host: host, drafts: BrokenDrafts(), autosaveDelay: .seconds(60))
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "only here")])
        await host.configure { $0.isOffline = true }
        let first = await detail.finish()
        XCTAssertFalse(first)
        await host.configure { $0.isOffline = false }
        let second = await detail.finish()
        XCTAssertTrue(second)
        let saved = await host.documents[key()]?.file.text("b1"), writes = await host.writes.count
        XCTAssertEqual(saved, "only here")
        XCTAssertEqual(writes, 1)
    }

    func testDamagedDraftIsPutAside() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = NoteOfflineDraftStore(directory: directory)
        let draft = NoteDraft(key: key(), base: nil, file: Fixture.note("x"), pendingOperationID: nil, updatedAt: Date())
        try await store.save(draft)
        func files() -> [URL] { (FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? []).filter { !$0.hasDirectoryPath } }
        try Data("{\"draft\":1,\"half".utf8).write(to: files()[0])
        do { _ = try await store.load(key()); XCTFail() } catch {}
        try await store.save(draft)
        XCTAssertEqual(files().count, 2)
        let again = try await store.load(key())
        XCTAssertEqual(again, draft)
    }

    // MARK: detail

    func testLeavingWaitsForTheRealSave() async throws {
        let host = await host()
        let gate = Gate()
        await host.configure { $0.saveGate = gate }
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60))
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "1")])
        let first = Task { await detail.save() }
        await gate.arrived()
        try detail.session.apply([replaceText("b2", 0, 3, "two", "2")])
        let second = Task { await detail.save() }
        for _ in 0..<20 { await Task.yield() }
        let finish = Task { await detail.finish() }
        for _ in 0..<20 { await Task.yield() }
        XCTAssertFalse(detail.session.isClosed)
        await gate.open()
        await first.value
        await second.value
        _ = await finish.value
        let texts = await host.documents[key()]?.file.texts
        XCTAssertEqual(texts, ["1", "2"])
    }

    func testAConflictDoesNotPutAnOldVersionOnTheCard() async throws {
        let host = await host()
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60))
        var saved: [NoteVersion] = []
        detail.onSaved = { _, version, _ in saved.append(version) }
        await detail.open()
        try detail.session.apply([replaceText("b1", 0, 3, "one", "1")])
        await host.put(Fixture.note("theirs"), noteVersion("v2"), at: key())
        await detail.save()
        _ = await detail.finish()
        XCTAssertEqual(saved, [])
    }

    func testFormatUndoNeverTakesBackAWordOfTheInputMethod() async throws {
        let host = await host()
        var feedback: [NotesFeedback] = []
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60)) { feedback.append($0) }
        await detail.open()
        detail.format.request()
        await eventually { !detail.format.isBusy }
        detail.format.decideAll(.accepted)
        await detail.confirmFormat()
        let undo = try XCTUnwrap(feedback.first?.undoOperation)
        detail.session.composition.setComposing(true)
        await undo.perform()
        XCTAssertEqual(feedback.count, 1)   // Nothing is said before it happened.
        try detail.session.apply([replaceText("b1", 3, 3, "", "字")], coalesce: true)
        detail.session.composition.setComposing(false)
        XCTAssertEqual(detail.session.file.text("b1"), "one字")
        XCTAssertEqual(detail.session.file.block(id: "b1")?.type, "bulletListItem")
        await eventually { feedback.count == 2 }
        XCTAssertEqual(feedback.last?.message, NotesStrings().undoExpired)
        XCTAssertEqual(feedback.last?.kind, .error)
        XCTAssertEqual(detail.session.file.block(id: "b1")?.type, "bulletListItem")
    }

    /// The rights end while the input method is open, and no word comes out of it.
    func testFormatUndoAsksForTheRightsAfterTheInputMethod() async throws {
        let host = await host()
        var feedback: [NotesFeedback] = []
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60)) { feedback.append($0) }
        await detail.open()
        detail.format.request()
        await eventually { !detail.format.isBusy }
        detail.format.decideAll(.accepted)
        await detail.confirmFormat()
        detail.session.composition.setComposing(true)
        await feedback[0].undoOperation?.perform()
        await host.configure { $0.rights = [.read] }
        detail.session.composition.setComposing(false)
        await eventually { feedback.count == 2 }
        XCTAssertEqual(feedback.last?.message, NotesStrings().permissionDenied)
        XCTAssertEqual(detail.session.file.block(id: "b1")?.type, "bulletListItem")
    }

    /// A reload finds out that the note is read only, right after a letter and before the draft timer.
    func testRightsLostRightAfterAnEditKeepTheText() async throws {
        for isDiskFull in [false, true] {
            for rights in [NotesCapabilities.read, []] {
                let host = await host()
                let memory = MemoryDrafts(), full = BrokenDrafts()
                let session = await openSession(host, isDiskFull ? full : memory)
                try session.apply([replaceText("b1", 0, 3, "one", "new")])
                await host.configure { $0.rights = rights }
                await session.load()
                XCTAssertFalse(session.isEditable)
                if isDiskFull {
                    XCTAssertEqual(session.file.text("b1"), "new")
                    XCTAssertTrue(session.hasUnsavedChanges)
                    XCTAssertEqual(session.isReadable, rights.contains(.read))   // Kept, but not shown.
                    XCTAssertEqual(session.capabilities, rights)
                    await host.configure { $0.rights = [.read, .edit] }
                    await session.retry()
                    XCTAssertTrue(session.isReadable)
                    let saved = await host.documents[key()]?.file.text("b1")
                    XCTAssertEqual(saved, "new")
                } else {
                    await session.close()
                    let kept = await memory.load(key())
                    XCTAssertEqual(kept?.file.text("b1"), "new")
                }
            }
        }
    }

    func testFormatUndoAndVersions() async throws {
        enum Case: CaseIterable { case ownSave, otherVersion, undoAndRedo, noFormatRight }
        for kind in Case.allCases {
            let host = await host()
            var feedback: [NotesFeedback] = []
            let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60)) { feedback.append($0) }
            await detail.open()
            detail.format.request()
            await eventually { !detail.format.isBusy }
            detail.format.decideAll(.accepted)
            await detail.confirmFormat()
            switch kind {
            case .ownSave: await detail.save()
            case .otherVersion: detail.versionChanged(from: noteVersion("v1"), to: noteVersion("v2"))
            case .undoAndRedo: detail.session.undo(); detail.session.redo()
            case .noFormatRight: await host.configure { $0.rights = [.read, .edit] }
            }
            await feedback[0].undoOperation?.perform()
            XCTAssertEqual(detail.session.file.block(id: "b1")?.type, kind == .ownSave ? "paragraph" : "bulletListItem", "\(kind)")
            XCTAssertEqual(feedback.last?.kind, kind == .ownSave ? .info : .error, "\(kind)")
        }
    }

    // MARK: library

    func testRetryKeepsTheChangeThatFailed() async throws {
        let host = TestHost()
        await host.put(NotesLibrary(folders: [], items: [item("1"), item("2")], capabilities: [.read]), in: alpha)
        let model = NotesLibraryModel(scope: alpha, host: host)
        await model.load()
        await host.configure { $0.failing = ["1"] }
        await model.perform(.archive, on: ["1"])
        await model.perform(.move(toFolderID: "9"), on: ["2"])
        await host.configure { $0.failing = [] }
        await model.retryFailed()
        let mutations = await host.mutations
        XCTAssertEqual(mutations.map(\.0), [.archive, .move(toFolderID: "9"), .archive])
        XCTAssertEqual(mutations[2].1, mutations[0].1)
        XCTAssertEqual(model.item("1")?.isArchived, true)
        XCTAssertNil(model.item("1")?.folderID)
    }

    func testLostAnswerOfANewNoteBelongsToItsFolder() async throws {
        let host = TestHost()
        await host.put(NotesLibrary(folders: ["a", "b"].map { NoteFolder(id: $0, name: $0, icon: NoteIcon(), noteCount: 0, capabilities: [.read, .create]) }, items: [], capabilities: [.read, .create]), in: alpha)
        let model = NotesLibraryModel(scope: alpha, host: host)
        await model.load()
        await host.configure { $0.losesCreateAnswer = true }
        let lost = await model.createNote(in: "a")
        XCTAssertNil(lost)
        await host.configure { $0.losesCreateAnswer = false }
        let other = await model.createNote(in: "b")
        XCTAssertEqual(other?.folderID, "b")
        let again = await model.createNote(in: "a")
        XCTAssertEqual(again?.folderID, "a")
        let count = await host.created.count
        XCTAssertEqual(count, 2)
    }

    func testShareStopsWithTheAccount() async throws {
        let host = TestHost(), gate = Gate()
        await host.configure { $0.rightsGate = gate }
        let model = NotesLibraryModel(scope: alpha, host: host)
        let share = Task { await model.shareLink(for: .library) }
        await gate.arrived()
        model.close()
        await gate.open()
        let link = await share.value
        XCTAssertNil(link)
        let shares = await host.shares
        XCTAssertEqual(shares, 0)
    }

    // MARK: exact ranges and comments

    private func thread(_ id: String, _ from: Int, _ to: Int, _ quote: String, block: String = "b1") -> NoteCommentThread {
        NoteCommentThread(id: id, anchor: NoteCommentAnchor(blockID: block, from: from, to: to, quote: quote),
                          comments: [NoteComment(id: "c-" + id, authorName: "Sam", isOwn: true, text: "x", createdAt: Date(timeIntervalSinceReferenceDate: 0))], isResolved: false)
    }

    func testDeletingTheFirstOfTwoEqualWords() throws {
        var bold = NoteStyles()
        bold[.bold] = true
        let file = NoteFile.new(blocks: [NoteBlock(id: "b1", type: "paragraph", content: .inline([.text("word "), .text("word", styles: bold)]))])
        let operations = NoteEditorProjection(file: file).change(line: 0, to: "word", edited: 0..<5, in: file)
        XCTAssertEqual(operations, [replaceText("b1", 0, 5, "word ", "")])
        XCTAssertEqual(try applying(operations, to: file).blocks[0].inlineItems, [.text("word", styles: bold)])
        // An input method can replace more than it changed.
        let change = NoteEditorProjection(file: Fixture.note("say ni now")).change(line: 0, to: "say 你 now", edited: 4..<6, in: Fixture.note("say ni now"))
        XCTAssertEqual(change, [replaceText("b1", 4, 6, "ni", "你")])
    }

    /// Two emoji can share one half of their UTF-16 pair.
    func testEditedRangesNeverSplitACharacter() throws {
        func result(_ old: String, _ new: String, _ edited: Range<Int>) throws -> String? {
            let file = Fixture.note(old)
            return try applying(NoteEditorProjection(file: file).change(line: 0, to: new, edited: edited, in: file), to: file).text("b1")
        }
        XCTAssertEqual(try result("😀", "😁", 0..<2), "😁")
        var seed: UInt64 = 11
        func random(_ limit: Int) -> Int { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return Int((seed >> 33) % UInt64(max(1, limit))) }
        let parts = ["😀", "😁", "👋🏽", "👋", "👩‍👩‍👧‍👦", "👩‍👧", "e\u{301}", "e", "\u{301}", "🇩🇪", "🇫🇷", "你", " ", "word", "𝒳", "\u{200D}"]
        func text(_ limit: Int) -> String { (0..<random(limit)).map { _ in parts[random(parts.count)] }.joined() }
        for round in 0..<4_000 {
            let old = text(6), insert = text(3)
            // A text view can replace any scalars, not only whole characters.
            let places = Array(old.unicodeScalars.indices) + [old.unicodeScalars.endIndex]
            let a = random(places.count), b = a + random(places.count - a)
            let new = String(old[..<places[a]]) + insert + String(old[places[b]...])
            let edited = places[a].utf16Offset(in: old)..<places[b].utf16Offset(in: old)
            XCTAssertEqual(Array(try result(old, new, edited)!.utf16), Array(new.utf16), "round \(round)")
        }
    }

    private func comments(_ file: NoteFile, _ threads: [NoteCommentThread], load: Bool = true) async -> (NoteCommentsModel, NoteDocumentSession, TestHost) {
        let host = TestHost()
        await host.put(file, noteVersion("v1"), at: key())
        await host.configure { $0.threads = threads }
        let session = await openSession(host)
        let model = NoteCommentsModel(session: session, host: host)
        if load { await model.load() }
        return (model, session, host)
    }

    func testSeveralOperationsMoveAnAnchorOneByOne() async throws {
        let (model, session, _) = await comments(Fixture.note("abc"), [thread("t", 1, 2, "b")])
        try session.apply([replaceText("b1", 0, 0, "", "x"), replaceText("b1", 4, 4, "", "y")])
        XCTAssertEqual(model.threads[0].anchor, NoteCommentAnchor(blockID: "b1", from: 2, to: 3, quote: "b"))
        try session.apply([replaceText("b1", 2, 3, "b", ""), replaceText("b1", 2, 2, "", "b")])
        XCTAssertEqual(model.threads[0].anchor?.invalidation, .textRemoved)
    }

    func testNewHeadingWithTheSameWordsDoesNotTakeTheComment() async throws {
        let (model, session, host) = await comments(Fixture.note("one two"), [thread("t", 4, 7, "two")])
        await host.configure { $0.plan = NoteFormatPlan(blocks: [.init(id: "b1", segments: [
            NoteFormatSegment(text: "one ", kind: "paragraph", level: nil, headingBefore: nil),
            NoteFormatSegment(text: "two", kind: "paragraph", level: nil, headingBefore: "two")
        ])]) }
        let format = NoteFormatModel(session: session, host: host)
        format.request()
        await eventually { !format.isBusy }
        format.decideAll(.accepted)
        try await format.confirm()
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "heading", "paragraph"])
        XCTAssertEqual(session.file.texts, ["one ", "two", "two"])
        XCTAssertEqual(model.threads[0].anchor?.blockID, session.file.blocks[2].id)
        session.undo()
        XCTAssertEqual(session.file.texts, ["one two"])
        XCTAssertEqual(model.threads[0].anchor?.blockID, "b1")
    }

    func testTextDeletedBeforeTheCommentsLoadedStaysLost() async throws {
        for saves in [false, true] {
            let (model, session, _) = await comments(Fixture.note("word word"), [thread("t", 0, 4, "word")], load: false)
            try session.apply([replaceText("b1", 0, 5, "word ", "")])
            if saves { await session.save() } else { session.undo() }
            await model.load()
            XCTAssertEqual(model.threads[0].anchor?.invalidation, .textRemoved, "\(saves)")
        }
    }

    func testEditWhileACommentIsSentMovesIt() async throws {
        let (model, session, host) = await comments(Fixture.note("one two"), [])
        let gate = Gate()
        await host.configure { $0.commentGate = gate }
        let anchor = NoteCommentAnchor(blockID: "b1", from: 4, to: 7, quote: "two")
        let submit = Task { await model.submit(.create(anchor: anchor, text: "x")) }
        await gate.arrived()
        try session.apply([replaceText("b1", 0, 0, "", "zz")])
        await gate.open()
        _ = await submit.value
        XCTAssertEqual(model.threads[0].anchor?.from, 6)
    }

    func testCommentOnNewTextSavesTheNoteFirst() async throws {
        let host = await host()
        let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60))
        await detail.open()
        try detail.session.apply([replaceText("b1", 3, 3, "", " new")])
        let change = NoteCommentChange.create(anchor: NoteCommentAnchor(blockID: "b1", from: 4, to: 7, quote: "new"), text: "x")
        let isSent = await detail.comments.submit(change)
        XCTAssertTrue(isSent)
        let saved = await host.documents[key()]?.file.text("b1"), used = await host.commentVersions
        XCTAssertEqual(saved, "one new")
        XCTAssertEqual(used, [noteVersion("v101")])
        try detail.session.apply([replaceText("b1", 0, 0, "", "x")])
        await host.configure { $0.isOffline = true }
        let second = await detail.comments.submit(.create(anchor: NoteCommentAnchor(blockID: "b1", from: 0, to: 1, quote: "x"), text: "y"))
        XCTAssertFalse(second)
        XCTAssertEqual(detail.comments.failure, .offline)
        XCTAssertNotNil(detail.comments.draft)
        let count = await host.changes.count
        XCTAssertEqual(count, 1)
    }

    func testReloadDuringASubmitBlocksNothing() async throws {
        let (model, _, host) = await comments(Fixture.note("one"), [thread("t", 0, 3, "one")])
        let gate = Gate()
        await host.configure { $0.commentGate = gate }
        let submit = Task { await model.submit(.reply(threadID: "t", text: "x")) }
        await gate.arrived()
        await model.load()
        await gate.open()
        let isSent = await submit.value
        XCTAssertTrue(isSent)
        XCTAssertFalse(model.isSubmitting)
        XCTAssertFalse(model.isLoading)
        let next = await model.submit(.reply(threadID: "t", text: "y"))
        XCTAssertTrue(next)
    }

    func testDeniedReadsClearTheComments() async throws {
        let (model, _, host) = await comments(Fixture.note("one"), [thread("t", 0, 3, "one")])
        await host.configure { $0.commentFailure = .permissionDenied }
        await model.submit(.reply(threadID: "t", text: "x"))
        XCTAssertEqual(model.threads.count, 1)   // Only this action was refused.
        await host.configure { $0.deniesReads = true }
        await model.load()
        XCTAssertEqual(model.threads, [])
        XCTAssertNil(model.draft)
        XCTAssertTrue(model.isRevoked)
    }

    func testReplyToAResolvedThreadIsNotSent() async throws {
        let (model, _, host) = await comments(Fixture.note("one"), [thread("t", 0, 3, "one")])
        await host.configure { $0.threads[0].isResolved = true }
        await model.load()
        let isSent = await model.submit(.reply(threadID: "t", text: "x"))
        XCTAssertFalse(isSent)
        let gone = await model.submit(.reply(threadID: "other", text: "x"))
        XCTAssertFalse(gone)
        let count = await host.changes.count
        XCTAssertEqual(count, 0)
    }

    // MARK: format

    func testParagraphKeepsPropertiesOfAnotherVersion() async throws {
        let file = try NoteDocumentCodec.decode(Data(#"[{"id":"p","type":"paragraph","props":{"level":9,"start":"x"},"content":"one"}]"#.utf8))
        let source = NoteFormatEngine.sources(in: file, selection: nil)
        let request = NoteFormatRequest(key: key(), baseVersion: noteVersion("v"), revision: 1, generation: 1, extent: .wholeDocument, selection: nil, sources: source)
        let same = NoteFormatPlan(blocks: [.init(id: "p", segments: [NoteFormatSegment(text: "one", kind: "paragraph", level: nil, headingBefore: nil)])])
        XCTAssertThrowsError(try NoteFormatEngine.proposal(for: request, plan: same, file: file)) { XCTAssertEqual($0 as? NoteFormatError, .nothingToFormat) }
    }

    func testCanceledConfirmChangesNoLaterReview() async throws {
        let host = await host()
        let session = await openSession(host)
        let model = NoteFormatModel(session: session, host: host)
        model.request()
        await eventually { !model.isBusy }
        model.decideAll(.accepted)
        let gate = Gate()
        await host.configure { $0.rightsGate = gate }
        let confirm = Task { () -> Bool in
            do { try await model.confirm(); return false } catch { return error is CancellationError }
        }
        await gate.arrived()
        do { try await model.confirm(); XCTFail() } catch { XCTAssertTrue(error is CancellationError) }   // The second tap.
        model.cancel()
        model.request()
        await eventually { !model.isBusy }
        await host.configure { $0.rights = [.read] }
        await gate.open()
        let isCanceled = await confirm.value
        XCTAssertTrue(isCanceled)
        guard case .reviewing = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "paragraph"])
    }

    // MARK: codec

    func testTwoBlocksWithOneID() throws {
        let text = #"[{"id":"p","type":"paragraph","content":"one"},{"id":"p","type":"paragraph","content":"two"}]"#
        let file = try NoteDocumentCodec.decode(Data(text.utf8))
        XCTAssertEqual(String(decoding: try NoteDocumentCodec.encode(file), as: UTF8.self), text)
        let next = try applying([replaceText(file.blocks[1].id!, 0, 3, "two", "2")], to: file)
        XCTAssertEqual(next.texts, ["one", "2"])
        XCTAssertEqual(next.blocks[0], file.blocks[0])
        XCTAssertNotEqual(next.blocks[1].json.objectValue?["id"], .string("p"))
    }

    func testFormsThatTheWebReaderProtects() throws {
        func access(_ json: String) throws -> NoteBlockAccess { NoteBlock(json: try NoteJSON.parse(Data(json.utf8))).access }
        for content in [#""headerRows":2,"rows":[{"cells":["a"]}]"#, #""columnWidths":["x"],"rows":[{"cells":["a"]}]"#,
                        #""rows":[{"cells":[{"type":"tableCell","content":"a","props":{"colspan":0}}]}]"#, #""rows":[{"cells":[{"type":"tableCell","props":{"odd":1}}]}]"#] {
            XCTAssertEqual(try access(#"{"id":"t","type":"table","content":{"type":"tableContent",\#(content)}}"#), .readOnly, content)
        }
        XCTAssertEqual(try access(#"{"id":"i","type":"image","content":"text"}"#), .readOnly)
        XCTAssertEqual(try access(#"{"id":"i","type":"image","content":[]}"#), .media)
        XCTAssertThrowsError(try NoteJSON.parse(Data(#"{"a":1,"\u0061":2}"#.utf8)))
    }

    func testNewerFormatIsNotChangedByTheEngine() throws {
        let file = try NoteDocumentCodec.decode(Data(#"{"format":"open-note-editor/note","schemaVersion":2,"blocks":[{"id":"p","type":"paragraph"}]}"#.utf8))
        XCTAssertThrowsError(try applying([.remove(ids: ["p"])], to: file))
        XCTAssertThrowsError(try applying([.update(id: "p", blockType: String(repeating: "x", count: 1_000_001), props: nil)], to: Fixture.note("x"))) {
            XCTAssertNotNil($0 as? NoteOperationError)
        }
    }

    /// E13: the first request reaches the server after its retry.
    func testFirstRequestArrivesAfterTheRetry() async throws {
        let host = await host()
        let session = await openSession(host)
        try session.apply([replaceText("b1", 0, 3, "one", "A")])
        await host.configure { $0.losesRequest = true }
        await session.save()
        await host.configure { $0.losesRequest = false }
        await session.retry()
        try session.apply([replaceText("b2", 0, 3, "two", "B")])
        await session.save()
        let late = await host.lost
        let answer = try await host.save(late!.0, context: late!.1)
        XCTAssertEqual(answer, .saved(noteVersion("v101")))
        let texts = await host.documents[key()]?.file.texts, writes = await host.writes.count
        XCTAssertEqual(texts, ["A", "B"])
        XCTAssertEqual(writes, 2)
        XCTAssertEqual(session.state, .clean)
    }
}
