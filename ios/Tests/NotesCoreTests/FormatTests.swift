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

    func testLocalHeadingsSharedFixture() throws {
        struct FixtureCase: Decodable {
            let name: String
            let sources: [NoteFormatSource]
            let selected: [String]?
            let expected: [String]
        }
        struct FixtureFile: Decodable {
            let version: Int
            let cases: [FixtureCase]
        }
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("test/fixtures/local-headings.json"))
        let fixture = try JSONDecoder().decode(FixtureFile.self, from: data)
        XCTAssertEqual(fixture.version, 1)
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 25)
        for item in fixture.cases {
            let actual = NoteFormatEngine.localHeadingCandidates(in: item.sources, selected: item.selected)
            XCTAssertEqual(actual.count, item.expected.count, "\(item.name): count mismatch \(actual.map(\.id)) != \(item.expected)")
            for (candidate, expectedID) in zip(actual, item.expected) {
                XCTAssertTrue(sameBytes(candidate.id, expectedID), "\(item.name): id mismatch \(candidate.id) != \(expectedID)")
                XCTAssertEqual(candidate.kind, "paragraph", "\(item.name): expected paragraph")
                if let source = item.sources.first(where: { sameBytes($0.id, expectedID) }) {
                    XCTAssertTrue(sameBytes(candidate.text, source.text), "\(item.name): exact original text changed")
                }
            }
        }
    }

    func testLocalHeadingsDocumentParityProtectionUndoAndIdempotency() async throws {
        var bold = NoteStyles()
        bold[.bold] = true
        let h1 = NoteBlock(id: "title", type: "heading", props: NoteJSONObject([("level", .number(.init(1)))]), content: .inline([.text("Q2 记录")]))
        let lead = NoteBlock(id: "h1", type: "paragraph", content: .inline([
            .text("  "), .text("Plan", styles: bold), .text(" "),
            .link(href: "https://example.com/p", content: [.text("A")]), .text("  "),
        ]))
        let body = Fixture.paragraph("p1", "A much longer following paragraph that acts strictly as context.")
        let guarded = Fixture.paragraph("g1", "Locked:")
        let file = NoteFile.new(blocks: [h1, lead, body, guarded])
        let protection = NoteBlockProtection(ids: ["g1"])

        // Collapsed cursor considers the whole note; protection omits `g1`.
        XCTAssertEqual(NoteFormatEngine.localHeadingCandidates(in: file, selection: caret("p1", 2), protection: protection).map(\.id), ["h1"])
        // Single-word selection inside `h1` proposes the whole block with `p1` as context.
        XCTAssertEqual(NoteFormatEngine.localHeadingCandidates(in: file, selection: range("h1", 2, "h1", 6), protection: protection).map(\.id), ["h1"])
        // Non-collapsed selection inside a protected block returns empty (not whole note).
        XCTAssertTrue(NoteFormatEngine.localHeadingCandidates(in: file, selection: range("g1", 0, "g1", 4), protection: protection).isEmpty)
        // Protected context paragraph is skipped by `sources(in:selection:protection:)`.
        XCTAssertTrue(NoteFormatEngine.localHeadingCandidates(in: file, selection: nil, protection: NoteBlockProtection(ids: ["p1", "g1"])).isEmpty)

        // Apply only the accepted candidate via NoteFormatEngine.proposal (keeping existing H1 untouched).
        let (model, session, _) = await model(file)
        _ = model
        let candidates = NoteFormatEngine.localHeadingCandidates(in: session.file, protection: protection)
        let req = NoteFormatRequest(
            key: key(), baseVersion: noteVersion("v1"), revision: session.revision, generation: 1,
            extent: .selection, selection: nil, sources: candidates
        )
        let plan = NoteFormatPlan(blocks: candidates.map { .init(id: $0.id, segments: [seg($0.text, "heading", 2)]) })
        var proposal = try NoteFormatEngine.proposal(for: req, plan: plan, file: session.file)
        XCTAssertEqual(NoteHeadingTransition.promotedBlockIDs(in: proposal), [])
        proposal.hunks[0].decision = .accepted
        XCTAssertEqual(NoteHeadingTransition.promotedBlockIDs(in: proposal), ["h1"])

        let before = session.file
        let comment = NoteCommentAnchor(blockID: "h1", from: 2, to: 6, quote: "Plan")
        let ops = NoteFormatEngine.operations(accepting: proposal)
        try session.apply(ops)
        XCTAssertEqual(session.file.block(id: "title"), h1)
        XCTAssertEqual(session.file.block(id: "h1")?.type, "heading")
        XCTAssertEqual(session.file.block(id: "h1")?.props["level"]?.intValue, 2)
        XCTAssertEqual(session.file.block(id: "h1")?.inlineItems, lead.inlineItems)
        XCTAssertEqual(session.file.block(id: "p1"), body)
        XCTAssertEqual(session.file.block(id: "g1"), guarded)
        let mapped = comment.mapped(through: ops[0], before: before, after: session.file)
        XCTAssertNil(mapped.invalidation)
        XCTAssertEqual(session.file.text(mapped.blockID)?.utf16Slice(mapped.from, mapped.to), "Plan")

        // Idempotent on repeated execution.
        XCTAssertTrue(NoteFormatEngine.localHeadingCandidates(in: session.file, protection: protection).isEmpty)

        // Single undo restores the full original document.
        session.undo()
        XCTAssertEqual(session.file, before)
        XCTAssertFalse(session.canUndo)
    }

    func testHeadingTransitionHelperTimingAndFiltering() {
        let start = NoteHeadingTransition.frame(at: 0)
        let mid = NoteHeadingTransition.frame(at: 0.5)
        let end = NoteHeadingTransition.frame(at: 1)
        XCTAssertEqual(start.opacity, 0, accuracy: 0.0001)
        XCTAssertEqual(end.opacity, 0, accuracy: 0.0001)
        XCTAssertGreaterThan(mid.opacity, 0.9)
        XCTAssertLessThan(start.center, mid.center)
        XCTAssertLessThan(mid.center, end.center)
        XCTAssertEqual(NoteHeadingTransition.frame(at: -5), start)
        XCTAssertEqual(NoteHeadingTransition.frame(at: 5), end)
        XCTAssertEqual(NoteHeadingTransition.frame(at: .nan), end)
        for step in 0...10 {
            let stops = NoteHeadingTransition.stops(for: NoteHeadingTransition.frame(at: Double(step) / 10))
            XCTAssertEqual(stops.count, 3)
            XCTAssertLessThanOrEqual(stops[0], stops[1])
            XCTAssertLessThanOrEqual(stops[1], stops[2])
            XCTAssertGreaterThanOrEqual(stops[0], 0)
            XCTAssertLessThanOrEqual(stops[2], 1)
        }
        let before = NoteEditorProjection(file: NoteFile.new(blocks: [
            Fixture.paragraph("p1", "Intro"),
            Fixture.paragraph("p2", "Body"),
            NoteBlock(id: "h0", type: "heading", props: NoteJSONObject([("level", .number(.init(2)))]), content: .inline([.text("Existing")])),
        ]))
        let after = NoteEditorProjection(file: NoteFile.new(blocks: [
            NoteBlock(id: "p1", type: "heading", props: NoteJSONObject([("level", .number(.init(2)))]), content: .inline([.text("Intro")])),
            Fixture.paragraph("p2", "Body"),
            NoteBlock(id: "h0", type: "heading", props: NoteJSONObject([("level", .number(.init(2)))]), content: .inline([.text("Existing")])),
        ]))
        let promoted = NoteHeadingTransition.promotedBlockIDs(from: before, to: after)
        XCTAssertEqual(promoted, ["p1"])
        XCTAssertEqual(NoteHeadingTransition.promotedBlockIDs(from: after, to: before), [])
        XCTAssertEqual(NoteHeadingTransition.filter(["p2", "p1", "p1", "h0"], confirmedIn: promoted), ["p1"])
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
