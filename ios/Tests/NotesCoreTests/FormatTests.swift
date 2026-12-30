import Foundation
import XCTest
@testable import NotesCore

/// E09, E17, E22: a format never changes a word, and never arrives at the wrong text.
@MainActor final class FormatTests: XCTestCase {
    private func seg(_ text: String, _ kind: String = "paragraph", _ level: Int? = nil, before: String? = nil) -> NoteFormatSegment {
        NoteFormatSegment(text: text, kind: kind, level: level, headingBefore: before)
    }
    private func request(_ file: NoteFile, _ selection: NoteSelection? = nil) -> NoteFormatRequest {
        NoteFormatRequest(key: key(), baseVersion: noteVersion("v1"), revision: 1, generation: 1, extent: selection == nil ? .wholeDocument : .selection,
                          selection: selection, sources: NoteFormatEngine.sources(in: file, selection: selection))
    }
    private func error(_ file: NoteFile, _ segments: [[NoteFormatSegment]]) -> NoteFormatError? {
        let request = request(file)
        do {
            _ = try NoteFormatEngine.proposal(for: request, plan: .init(blocks: zip(request.sources, segments).map { .init(id: $0.id, segments: $1) }), file: file)
            return nil
        } catch { return error as? NoteFormatError }
    }

    func testStaleSentenceIsTheOneOfTheWebPackage() throws {
        XCTAssertEqual(NoteFormatEngine.staleMessage, "The note changed. Request a new format.")
        XCTAssertEqual(NotesStrings().formatStale, NoteFormatEngine.staleMessage)
    }

    func testSourcesAreWholeBlocks() throws {
        let file = try NoteDocumentCodec.decode(Fixture.web)
        XCTAssertEqual(NoteFormatEngine.sources(in: file, selection: nil).map(\.id), ["h1", "p1", "b1", "n1", "n2"])
        let part = NoteFormatEngine.sources(in: file, selection: range("p1", 3, "p1", 5))
        XCTAssertEqual(part.map(\.text), ["Summary with bold and reference"])
        XCTAssertEqual(NoteFormatEngine.sources(in: file, selection: range("p1", 3, "b1", 2)).map(\.id), ["p1", "b1"])
        XCTAssertEqual(NoteFormatEngine.sources(in: file, selection: nil)[0].level, 1)
    }

    func testOfflineHeadingsPreserveSelectionContextAndProtection() {
        let file = Fixture.note("  计划  ", "A longer paragraph.", "  目标： ", "Question?",
                                String(repeating: "x", count: 66), "Two\u{2028}lines:",
                                String(repeating: "a", count: 63) + ":", String(repeating: "a", count: 64) + ":")
        let all = NoteFormatEngine.localHeadingCandidates(in: file)
        XCTAssertEqual(all.map(\.id), ["b1", "b3", "b7"])
        XCTAssertEqual(NoteFormatEngine.localHeadingCandidates(in: file, selection: caret("b2", 1)), all)
        let selection = range("b1", 3, "b1", 2)
        XCTAssertEqual(NoteFormatEngine.localHeadingCandidates(in: file, selection: selection).map(\.text), ["  计划  "])
        XCTAssertTrue(NoteFormatEngine.localHeadingCandidates(in: file, selection: selection, protection: .init(ids: ["b1"])).isEmpty)
        XCTAssertTrue(NoteFormatEngine.localHeadingCandidates(in: Fixture.note("a", "bc")).isEmpty)
    }

    func testPlanRules() {
        let one = Fixture.note("Plan e\u{301} go")
        XCTAssertNil(error(one, [[seg("Plan e\u{301} go", "heading", 2)]]))
        XCTAssertNil(error(one, [[seg("Plan "), seg("e\u{301} go")]]))
        XCTAssertEqual(error(one, [[seg("Plan é go")]]), .invalidPlan)               // Other bytes.
        XCTAssertEqual(error(one, [[seg("Plan e"), seg("\u{301} go")]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan ")]]), .invalidPlan)
        XCTAssertEqual(error(one, [[]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go", "heading", 3)]]), .invalidPlan)   // No section above.
        XCTAssertNil(error(one, [[seg("Plan e\u{301} go", "heading", 3, before: "Part")]]))
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go", "heading", 1)]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go", "paragraph", 2)]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go", "quote")]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go", before: "a\nb")]]), .invalidPlan)
        XCTAssertEqual(error(one, [[seg("Plan e\u{301} go")]]), .nothingToFormat)
        XCTAssertEqual(error(one, []), .invalidPlan)
        let list = NoteFile.new(blocks: [Fixture.paragraph("l", "one two", type: "bulletListItem")])
        XCTAssertEqual(error(list, [[seg("one "), seg("two")]]), .invalidPlan)
        XCTAssertEqual(error(list, [[seg("one two", "numberedListItem")]]), .invalidPlan)
        XCTAssertEqual(NoteFormatEngine.sources(in: Fixture.note(" ", "\u{FFFC}"), selection: nil), [])
    }

    func testLinksMarksAttachmentsAndIDsSurvive() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        let request = request(file, range("m2", 0, "m2", 4))
        XCTAssertEqual(request.blockIDs, ["m2"])
        let text = file.text("m2")!
        let plan = NoteFormatPlan(blocks: [.init(id: "m2", segments: [seg(text.utf16Slice(0, 8), "heading", 2, before: "Intro"), seg(text.utf16Slice(8, text.utf16.count))])])
        var proposal = try NoteFormatEngine.proposal(for: request, plan: plan, file: file)
        XCTAssertEqual(proposal.hunks.count, 1)
        XCTAssertEqual(NoteFormatEngine.operations(accepting: proposal), [])
        proposal.hunks[0].decision = .accepted
        let next = try applying(NoteFormatEngine.operations(accepting: proposal), to: file)
        XCTAssertEqual(next.blocks.map(\.type), ["heading", "heading", "heading", "paragraph", "image", "futureChart", "paragraph"])
        XCTAssertEqual(next.blocks[2].id, "m2")
        XCTAssertEqual(next.blocks[2].plainText! + next.blocks[3].plainText!, text)
        XCTAssertEqual(next.blocks[3].children, file.block(id: "m2")?.children)
        XCTAssertTrue(next.blocks[3].inlineItems!.contains { $0.json.objectValue?["type"] == .string("mention") })
        XCTAssertTrue(next.blocks[3].inlineItems!.contains { if case .link = $0.kind { true } else { false } })
        for id in ["m1", "m3", "m4"] { XCTAssertEqual(next.block(id: id), file.block(id: id)) }

        // The comment goes with its words.
        let anchor = NoteCommentAnchor(blockID: "m2", from: 9, to: 12, quote: text.utf16Slice(9, 12))
        let operations = NoteFormatEngine.operations(accepting: proposal)
        let moved = anchor.mapped(through: operations[0], before: file, after: next)
        XCTAssertNil(moved.invalidation)
        XCTAssertEqual(next.text(moved.blockID)?.utf16Slice(moved.from, moved.to), anchor.quote)
    }

    private func model(_ file: NoteFile = Fixture.note("one", "two")) async -> (NoteFormatModel, NoteDocumentSession, TestHost) {
        let host = TestHost()
        await host.put(file, noteVersion("v1"), at: key())
        let session = await openSession(host)
        return (NoteFormatModel(session: session, host: host), session, host)
    }

    private func review(_ model: NoteFormatModel) async -> NoteFormatProposal? {
        model.request()
        await eventually { !model.isBusy }
        if case .reviewing(let proposal) = model.phase { return proposal }
        return nil
    }

    func testProtectedDescendantsLeaveOtherFormatHunksApplicable() async throws {
        let parent = Fixture.paragraph("parent", "one two", children: [Fixture.paragraph("child", "locked")])
        let list = Fixture.paragraph("list", "item", type: "bulletListItem", children: [
            NoteBlock(id: "future", type: "future")
        ])
        let (model, session, _) = await model(.new(blocks: [parent, list, Fixture.paragraph("free", "three")]))
        session.blockProtection = .init(ids: ["child"])
        let proposal = await review(model)
        XCTAssertEqual(proposal?.request.blockIDs, ["free"])
        model.decideAll(.accepted)
        try await model.confirm()
        XCTAssertEqual(session.file.blocks[0], parent)
        XCTAssertEqual(session.file.blocks[1], list)
        XCTAssertEqual(session.file.blocks[2].type, "bulletListItem")
    }

    func testProtectionDuringFormatDropsOnlyBlockedSplit() async throws {
        let parent = Fixture.paragraph("parent", "one two", children: [Fixture.paragraph("child", "locked")])
        let (model, session, host) = await model(.new(blocks: [parent, Fixture.paragraph("free", "three")]))
        let gate = Gate()
        let plan = NoteFormatPlan(blocks: [
            .init(id: "parent", segments: [seg("one "), seg("two")]),
            .init(id: "free", segments: [seg("three", "heading", 2)])
        ])
        await host.configure { $0.formatGate = gate; $0.plan = plan }
        model.request()
        await gate.arrived()
        session.blockProtection = .init(ids: ["child"])
        await gate.open()
        await eventually { !model.isBusy }
        guard case .reviewing(let proposal) = model.phase else { return XCTFail("Expected review") }
        XCTAssertEqual(proposal.hunks.map(\.id), ["free"])
        model.decideAll(.accepted)
        try await model.confirm()
        XCTAssertEqual(session.file.blocks.first, parent)
        XCTAssertEqual(session.file.blocks.last?.type, "heading")
    }

    func testReviewAndOneUndoStep() async throws {
        let (model, session, _) = await model()
        let proposal = await review(model)
        XCTAssertEqual(proposal?.request.extent, .wholeDocument)
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "paragraph"])
        model.decideAll(.accepted)
        model.decide(.rejected, hunkID: "b1")
        try await model.confirm()
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "bulletListItem"])
        session.undo()
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "paragraph"])
        XCTAssertFalse(session.canUndo)
    }

    func testFormatSkipsProtectedTextAndRechecksAtConfirmation() async throws {
        let (model, session, _) = await model()
        session.blockProtection = .init(ids: ["b1"])
        let proposal = await review(model)
        XCTAssertEqual(proposal?.request.blockIDs, ["b2"])
        model.decideAll(.accepted)
        session.blockProtection = .init(ids: ["b1", "b2"])
        do { try await model.confirm(); XCTFail() }
        catch { XCTAssertEqual(error as? NoteFormatError, .protectedBlock) }
        XCTAssertEqual(session.file, Fixture.note("one", "two"))
        XCTAssertFalse(session.canUndo)
    }

    func testLateAnswerAfterAnEdit() async throws {
        let (model, session, host) = await model()
        let gate = Gate()
        await host.configure { $0.formatGate = gate }
        model.request()
        await gate.arrived()
        try session.apply([replaceText("b1", 0, 0, "", "x")])
        await gate.open()
        await eventually { !model.isBusy }
        XCTAssertEqual(model.phase, .failed(.stale))
        XCTAssertEqual(session.file.texts, ["xone", "two"])
    }

    func testEditDuringTheReview() async throws {
        let (model, session, _) = await model()
        _ = await review(model)
        model.decideAll(.accepted)
        try session.apply([replaceText("b2", 0, 0, "", "x")])
        XCTAssertTrue(model.isStale)
        do { try await model.confirm(); XCTFail() } catch { XCTAssertEqual(error as? NoteFormatError, .stale) }
        XCTAssertEqual(session.file.blocks.map(\.type), ["paragraph", "paragraph"])
    }

    func testAnswerForAnotherNoteOrAccountIsDropped() async throws {
        let (model, session, host) = await model()
        let gate = Gate()
        await host.configure { $0.formatGate = gate }
        model.request()
        await gate.arrived()
        await session.close()
        let before = session.file
        await gate.open()
        await eventually { !model.isBusy }
        XCTAssertEqual(model.phase, .failed(.stale))
        XCTAssertEqual(session.file, before)
    }

    func testCancelDeclineOfflineAndRights() async throws {
        let (model, session, host) = await model()
        let before = session.file
        let gate = Gate()
        await host.configure { $0.formatGate = gate }
        model.request()
        await gate.arrived()
        model.cancel()
        await gate.open()
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(model.phase, .idle)

        await host.configure { $0.formatGate = nil; $0.authorizes = false }
        _ = await review(model)
        XCTAssertEqual(model.phase, .declined)

        await host.configure { $0.authorizes = true; $0.formatFailure = .offline }
        _ = await review(model)
        XCTAssertEqual(model.phase, .failed(.invalidPlan))
        XCTAssertEqual(model.serviceFailure, .offline)

        await host.configure { $0.formatFailure = nil }
        _ = await review(model)
        model.decideAll(.accepted)
        await host.configure { $0.rights = [.read, .edit] }
        do { try await model.confirm(); XCTFail() } catch { XCTAssertEqual(error as? NoteFormatError, .notPermitted) }
        XCTAssertEqual(session.file, before)
        XCTAssertEqual(session.revision, 1)
    }

    func testWaitsForTheInputMethod() async throws {
        let (model, session, _) = await model()
        session.composition.setComposing(true)
        model.request()
        XCTAssertEqual(model.phase, .waitingForComposition)
        try session.apply([replaceText("b1", 3, 3, "", "字")])
        session.composition.setComposing(false)
        await eventually { !model.isBusy }
        guard case .reviewing(let proposal) = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertEqual(proposal.request.sources[0].text, "one字")
        session.composition.setComposing(true)
        model.decideAll(.accepted)
        do { try await model.confirm(); XCTFail() } catch { XCTAssertEqual(error as? NoteFormatError, .composing) }
        guard case .reviewing = model.phase else { return XCTFail() }
    }

    func testFormatUndoBelongsToTheOpenNote() async throws {
        let host = TestHost()
        await host.put(Fixture.note("one"), noteVersion("v1"), at: key())
        var feedback: [NotesFeedback] = []
        func open() async -> NoteDetailModel {
            let detail = NoteDetailModel(key: key(), host: host, drafts: MemoryDrafts(), autosaveDelay: .seconds(60)) { feedback.append($0) }
            await detail.open()
            _ = await review(detail.format)
            detail.format.decideAll(.accepted)
            await detail.confirmFormat()
            return detail
        }
        let first = await open()
        XCTAssertEqual(feedback.count, 1)
        XCTAssertEqual(feedback[0].undoOperation?.lifetime, .document)
        await feedback[0].undoOperation?.perform()
        await feedback[0].undoOperation?.perform()
        XCTAssertEqual(first.session.file.blocks.map(\.type), ["paragraph"])
        XCTAssertEqual(feedback.map(\.message), [NotesStrings().formatApplied, NotesStrings().formatUndone])

        // A later edit makes it expire, and a closed note answers nothing.
        let second = await open()
        try second.session.apply([replaceText("b1", 0, 0, "", "x")])
        await feedback[2].undoOperation?.perform()
        XCTAssertEqual(feedback.last?.message, NotesStrings().undoExpired)
        XCTAssertEqual(second.session.file.text("b1"), "xone")
        let third = await open()
        let undo = feedback.last?.undoOperation, count = feedback.count
        await third.closeNow()
        await undo?.perform()
        XCTAssertEqual(feedback.count, count)
        XCTAssertEqual(third.session.file.blocks.map(\.type), ["bulletListItem"])
    }

    func testRawTranscriptStaysAndGoesToItsPlace() async throws {
        let (_, session, _) = await model()
        var draft = NoteDictationDraft(id: UUID(), key: key(), rawTranscript: "um hello", editedText: "um hello", insertion: caret("b1", 3))
        draft.editedText = " Hello."
        XCTAssertEqual(draft.rawTranscript, "um hello")
        try session.insert(draft)
        XCTAssertEqual(session.file.texts, ["one Hello.", "two"])
        session.undo()
        XCTAssertEqual(session.file.texts, ["one", "two"])
        XCTAssertThrowsError(try session.insert(NoteDictationDraft(id: UUID(), key: key("1", beta), rawTranscript: "x", editedText: "x")))
        try session.apply([.remove(ids: ["b1"])])
        XCTAssertThrowsError(try session.insert(draft))
        XCTAssertEqual(session.file.texts, ["two"])
    }
}
